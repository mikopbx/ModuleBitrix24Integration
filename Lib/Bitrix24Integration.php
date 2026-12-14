<?php
/*
 * Copyright © MIKO LLC - All Rights Reserved
 * Unauthorized copying of this file, via any medium is strictly prohibited
 * Proprietary and confidential
 * Written by Alexey Portnov, 10 2020
 */

namespace Modules\ModuleBitrix24Integration\Lib;

use Modules\ModuleBitrix24Integration\bin\ConnectorDb;
use Modules\ModuleBitrix24Integration\Models\ModuleBitrix24Users;
use Phalcon\Mvc\Model\Manager;
use MikoPBX\Common\Models\CallQueues;
use MikoPBX\Common\Models\IncomingRoutingTable;
use MikoPBX\Common\Models\Extensions;
use MikoPBX\Core\System\Directories;
use MikoPBX\Modules\PbxExtensionBase;
use MikoPBX\PBXCoreREST\Lib\PBXApiResult;
use Modules\ModuleBitrix24Integration\Models\ModuleBitrix24Integration;
use MikoPBX\Core\System\Util;
use Modules\ModuleBitrix24Integration\Lib\Logger as MainLogger;
use Modules\ModuleBitrix24Integration\bin\WorkerBitrix24IntegrationHTTP;

class Bitrix24Integration extends PbxExtensionBase
{
    public const URI_OAUTH = 'https://oauth.bitrix.info/oauth/token/';

    public const API_LEAD_TYPE_ALL   = 'all';
    public const API_LEAD_TYPE_IN    = 'incoming';
    public const API_LEAD_TYPE_OUT   = 'outgoing';

    public const API_ATTACH_RECORD   = 'telephony.externalCall.attachRecord';
    public const API_CALL_FINISH     = 'telephony.externalcall.finish';
    public const API_CALL_HIDE       = 'telephony.externalcall.hide';
    public const API_CALL_SHOW       = 'telephony.externalcall.show';
    public const API_CALL_REGISTER   = 'telephony.externalcall.register';
    public const API_CRM_ADD_LEAD    = 'crm.lead.add';
    public const API_CRM_ADD_CONTACT = 'crm.contact.add';
    public const API_CRM_LIST_LEAD   = 'crm.lead.list';
    public const API_CRM_LIST_COMPANY= 'crm.company.list';
    public const API_CRM_COMPANY_CONTACT= 'crm.company.contact.items.get';
    public const API_CRM_CONTACT_COMPANY= 'crm.contact.company.items.get';
    public const API_CRM_LIST_CONTACT= 'crm.contact.list';

    public const OPEN_CARD_NONE      = 'NONE';
    public const OPEN_CARD_DIRECTLY  = 'DIRECTLY';
    public const OPEN_CARD_ANSWERED  = 'ANSWERED';

    public const B24_INTEGRATION_CHANNEL = 'b24_integration_channel';
    public const B24_SEARCH_CHANNEL      = 'b24_search_channel';
    public const B24_INVOKE_REST_CHANNEL = 'b24.invoke.channel';

    /**
     * Лимиты фоновой загрузки записи. Воркер во время загрузки отвечает на ping
     * (см. UploaderB24::createQueueTick), поэтому общий лимит выше прежних 30 с
     * curl: файл длинного разговора на медленном канале грузится минутами.
     */
    private const UPLOAD_MAX_SECONDS   = 900;
    private const UPLOAD_STALL_SECONDS = 60;

    /** Максимальное время конвертации одной записи. */
    private const CONVERT_MAX_SECONDS = 600;

    /** Ключ кеша (Redis) возможностей ffmpeg. */
    private const FFMPEG_CAPS_CACHE_KEY = 'ffmpeg_caps';

    /** Как долго не повторять подписку на события после ACCESS_DENIED. */
    private const EVENTS_BIND_RETRY_DELAY = 3600;

    public array $b24Users = [];
    public array $inner_numbers = [];
    public array $mobile_numbers = [];
    private $SESSION;
    public array $usersSettingsB24 = [];
    /** Deny-list: внутренние номера сотрудников, отключённых в «Фильтре по пользователям» (disabled=1). */
    public array $disabledNumbers = [];
    private array $mem_cache;
    private string $refresh_token;
    private string $portal;
    public bool $initialized = false;
    private string $b24_region;
    private string $client_id;
    private string $client_secret;
    private string $queueExtension = '';
    private string $queueUid = '';
    /**
     * Возможности ffmpeg в рамках процесса: ['found' => bool, 'mp3' => bool, 'path' => string].
     * См. getFfmpegCaps().
     */
    private ?array $ffmpegCaps = null;

    /** До этого времени eventsBind() не повторяет подписку после ACCESS_DENIED. */
    private int $eventsBindRetryAfter = 0;
    private bool $eventsBindDeniedLogged = false;
    public MainLogger $mainLogger;
    private bool $mainProcess = false;
    private int $updateTokenTime = 300;
    private int $authFailureCount = 0;
    public const AUTH_FAILURE_THRESHOLD = 5;

    public $lastContactId;
    public $lastCompanyId;
    public $lastLeadId;

    /** Уровень 3.2: фоновая сверка существования закешированных объектов CRM (sweep удалений). */
    public bool $cacheVerifyEnabled = true;

    public function __construct(string $logPrefix = '')
    {
        parent::__construct();
        $this->portal = '';
        if(php_sapi_name() === "cli"){
            $this->mainProcess     = cli_get_process_title() === WorkerBitrix24IntegrationHTTP::class;
        }
        $this->mainLogger =  new MainLogger('HttpConnection'.$logPrefix, 'ModuleBitrix24Integration');
        $this->mem_cache = [];
        $data = ConnectorDb::invoke(ConnectorDb::FUNC_GET_GENERAL_SETTINGS);
        if (is_object($data) && !empty($data->logLevel)) {
            $this->mainLogger->setLevel($data->logLevel);
        }
        if ($data === null
            || empty($data->portal)
            || empty($data->b24_region)) {
            $this->mainLogger->writeError('Settings not set...');
            return;
        }

        $this->SESSION  = empty($data->session) ? null : json_decode($data->session, true);
        if(empty($data->refresh_token) && $this->SESSION ){
            $data->refresh_token = $this->SESSION['refresh_token']??'';
        }

        if(empty($data->refresh_token)){
            $this->mainLogger->writeError('refresh_token not set...');
            return;
        }

        $this->portal           = ''.$data->portal;
        $this->refresh_token    = ''.$data->refresh_token;
        $this->b24_region       = ''.$data->b24_region;
        $this->client_id        = ''.$data->client_id;
        $this->client_secret    = ''.$data->client_secret;
        $this->initialized      = true;
        if('_www' !== $logPrefix){
            // Это работа web интерфейса. Обновление настроек не требуется.
            $this->updateSettings($data);
        }
        unset($data);
    }

    public function setIsNotMainProcess():void
    {
        $this->mainProcess = false;
        $this->mainLogger =  new MainLogger('HttpConnection_SYNC', 'ModuleBitrix24Integration');
    }

    public function updateSettings($settings=null):void
    {
        if($settings === null){
            /** @var ModuleBitrix24Integration $settings */
            $settings = ConnectorDb::invoke(ConnectorDb::FUNC_GET_GENERAL_SETTINGS);
        }
        if($settings === null){
            return;
        }
        if (!empty($settings->logLevel)) {
            $this->mainLogger->setLevel($settings->logLevel);
        }
        $this->b24GetPhones();
        $this->lastLeadId    = $settings->lastLeadId;
        $this->lastCompanyId = $settings->lastCompanyId;
        $this->lastContactId = $settings->lastContactId;

        $this->cacheVerifyEnabled = !isset($settings->cacheVerifyEnabled) || intval($settings->cacheVerifyEnabled) !== 0;

        $this->loadUsersSettings();
        $default_action = IncomingRoutingTable::findFirst('priority = 9999');
        if(!empty($settings->callbackQueue)){
            $filter =  [
                'conditions' => 'extension = :id: OR uniqid = :id:',
                'columns'    => ['extension,uniqid'],
                'bind'       => [
                    'id' => $settings->callbackQueue,
                ]
            ];
        }elseif ($default_action !== null) {
            $data        = $default_action->toArray();
            unset($default_action);
            $filter =  [
                'conditions' => 'extension = :extension:',
                'columns'    => ['extension,uniqid'],
                'bind'       => [
                    'extension' => $data['extension'],
                ]
            ];
        }
        if(!empty($filter)){
            $extData = CallQueues::findFirst($filter);
            if($extData){
                $this->queueExtension = $extData->extension;
                $this->queueUid       = $extData->uniqid;
            }
            unset($extData);
        }
    }

    /**
     * Единым запросом строит обе карты «Фильтра по пользователям» из одного
     * снимка ModuleBitrix24Users:
     *   - $this->usersSettingsB24 — включённые сотрудники (disabled <> 1 / NULL):
     *     внутренний номер → настройки (open_card_mode);
     *   - $this->disabledNumbers — deny-list явно отключённых (disabled = 1):
     *     внутренний номер → true.
     *
     * Один invoke (а не два с разными фильтрами) принципиален: ConnectorDb::getUsers
     * кладёт результат в общий ключ кеша ModuleBitrix24Users::class и читается он
     * сразу после invoke. При двух вызовах сбой/таймаут второго invoke оставил бы
     * в кеше результат первого, и мы прочитали бы чужой набор (включённых приняли
     * бы за отключённых и наоборот → сотрудники молча выпадают из интеграции).
     * Разбиваем один снимок в PHP — отравление кеша невозможно.
     *
     * Deny-list нужен потому, что отсутствие номера в usersSettingsB24 неоднозначно:
     * это и «не настроен» (должен обрабатываться — forum: исходящие не уходят в B24),
     * и «отключён в фильтре». Гейт AMI-воркера считает номер вовлечённым при наличии
     * в inner_numbers (полный снимок user.get из B24), поэтому disabled-сотрудник без
     * явного deny-list всё равно проходил бы фильтр и исключается только им.
     */
    private function loadUsersSettings(): void
    {
        $this->mainLogger->rotate();
        $this->usersSettingsB24 = [];
        $this->disabledNumbers  = [];
        // Мы не можем использовать JOIN в разных базах данных — тянем всех
        // пользователей одним запросом и разбиваем на включённых/отключённых здесь.
        $parameters = [
            'columns' => ['user_id,open_card_mode,disabled'],
        ];
        ConnectorDb::invoke(ConnectorDb::FUNC_GET_USERS, [$parameters]);
        $bitrix24UsersTmp = CacheManager::getCacheData(ModuleBitrix24Users::class);
        if(empty($bitrix24UsersTmp)){
            $this->mainLogger->writeInfo($bitrix24UsersTmp, 'empty ModuleBitrix24Users loadUsersSettings');
            return;
        }
        // NULL-safe: disabled=1 → отключён; всё остальное (0 / NULL / '') → включён.
        $uSettings    = []; // user_id → настройки включённого сотрудника
        $disabledById = []; // user_id → true (отключён в фильтре)
        foreach ($bitrix24UsersTmp as $uData){
            if((int)($uData['disabled'] ?? 0) === 1){
                $disabledById[$uData['user_id']] = true;
            }else{
                $uSettings[$uData['user_id']] = $uData;
            }
        }
        unset($bitrix24UsersTmp);
        $allIds = array_merge(array_keys($uSettings), array_keys($disabledById));
        if(empty($allIds)){
            return;
        }
        $parameters = [
            'conditions' => 'is_general_user_number = 1 AND type = "SIP" AND userid IN ({ids:array})',
            'columns'    => ['number,userid'],
            'bind'       => [
                'ids' => $allIds,
            ],
        ];
        $dbData = Extensions::find($parameters)->toArray();
        foreach ($dbData as $row){
            if(isset($disabledById[$row['userid']])){
                $this->disabledNumbers[$row['number']] = true;
            }else{
                $this->usersSettingsB24[$row['number']] = $uSettings[$row['userid']];
            }
        }
    }

    /**
     * Получает данные из кэш и чистит его
     *
     * @param  $key
     *
     * @return array | false
     */
    public function getMemCache($key)
    {
        $data = $this->mem_cache[$key] ?? false;
        if ($data) {
            unset($this->mem_cache[$key]);
        }

        return $data;
    }

    /**
     * Сохраняет значение в памяти процесса до первого чтения getMemCache().
     *
     * @param  string $key
     * @param  mixed  $data
     * @return void
     */
    public function setMemCache(string $key, $data): void
    {
        $this->mem_cache[$key] = $data;
    }

    /**
     *
     */
    public function checkNeedUpdateToken(): void
    {
        $s_refresh_token = $this->SESSION["refresh_token"] ?? '';
        $s_access_token  = $this->SESSION["access_token"] ?? '';
        $expires         = (int)($this->SESSION['expires']??0);

        if (empty($s_refresh_token) || empty($s_access_token)
            || ($expires - time()) < $this->updateTokenTime) {
            $this->SESSION = ['refresh_token' => $this->refresh_token];
            $this->updateToken();
        }
        // Обновим подписки на события.
        $this->eventsBind();
    }

    /**
     * Обновление / поддержание данных сессии. Коробочная версия.
     *
     * @param null $refresh_token
     *
     * @return bool
     */
    public function updateToken($refresh_token = null): bool
    {
        if(!$this->mainProcess && !$refresh_token){
            return $this->getTokenFromSettings();
        }
        if ($refresh_token) {
            $this->SESSION                  = [];
            $this->SESSION["refresh_token"] = $refresh_token;
        }
        if ( ! isset($this->SESSION["refresh_token"])) {
            return false;
        }

        return $this->authByCode($this->SESSION["refresh_token"], $this->b24_region, 'refresh_token');
    }

    /**
     * oAuth2 аутентификация по code.
     * @param string $code
     * @param string $region
     * @param string $grantType
     * @return bool
     */
    public function authByCode(string $code, string $region, string $grantType = 'authorization_code'): bool
    {
        $tokenKey = [
            'authorization_code' => 'code',
            'refresh_token' => 'refresh_token',
        ];
        $result = false;
        $oAuthToken = ModuleBitrix24Integration::getAvailableRegions()[$region];
        if(empty($oAuthToken['CLIENT_ID'])){
            $oAuthToken['CLIENT_ID']     = $this->client_id;
            $oAuthToken['CLIENT_SECRET'] = $this->client_secret;
        }
        $params     = [
            "grant_type"          => $grantType,
            "client_id"           => $oAuthToken['CLIENT_ID'],
            "client_secret"       => $oAuthToken['CLIENT_SECRET'],
            $tokenKey[$grantType]??'-' => $code,
        ];
        $query_data = $this->query(self::URI_OAUTH, $params);
        if( ($query_data['error']??'') === 'invalid_grant' ){
            // Не корректно выбран регион.
            $oAuthToken = ModuleBitrix24Integration::getAvailableRegions()['WORLD'];
            $params['client_id']     = $oAuthToken['CLIENT_ID'];
            $params['client_secret'] = $oAuthToken['CLIENT_SECRET'];
            $query_data = $this->query(self::URI_OAUTH, $params);
        }
        if (isset($query_data["access_token"])) {
            $result = true;
            $this->updateSessionData($query_data);
            if($grantType == 'authorization_code'){
                $ir = new Bitrix24InvokeRest();
                $ir->invoke('needRestart', []);
            }

            $this->mainLogger->writeInfo('The token has been successfully updated');
        }else{
            $this->mainLogger->writeError('Refresh token: response: '.json_encode($query_data).', params:'.json_encode($params));
        }
        return $result;
    }

    /**
     * Получение токен из настроек или кэш.
     * @return bool
     */
    private function getTokenFromSettings():bool
    {
        $result = false;
        usleep(500000);
        $session = CacheManager::getCacheData('access_token');
        if(!empty($session)){
            $this->SESSION = $session;
            $result = true;
            $this->mainLogger->writeInfo('Get token from cache: '.json_encode($session));
        }else{
            // Только mainProcess процесс может обновлять информацию по токену.
            // Тк кэш пуст, получаем из базы данных.
            $data = ConnectorDb::invoke(ConnectorDb::FUNC_GET_GENERAL_SETTINGS);
            if($data){
                $this->SESSION          = empty($data->session) ? null : json_decode($data->session, true);
                $result = true;
            }
            unset($data);
        }

        return $result;
    }

    /**
     * Совершает запрос с заданными данными по заданному адресу. В ответ ожидается JSON
     *
     * @param string        $url
     * @param array         $data
     * @param               $needBuildQuery false — тело уже готово (multipart, загрузка записи)
     * @param array         $extraCurlOptions дополняют/переопределяют стандартные опции cURL
     * @param callable|null $onTick см. execCurl(); null — обычный блокирующий запрос
     * @return array
     */
    private function query(string $url, array $data, $needBuildQuery = true, array $extraCurlOptions = [], ?callable $onTick = null): array
    {
        if(($data['grant_type']??'') !== 'refresh_token'){
            $expires = (int)($this->SESSION['expires']??0);
            if($expires - time() < $this->updateTokenTime){
                // Запрос обновленного token.
                $this->updateToken();
            }
        }
        if (parse_url($url) === false) {
            return [];
        }
        $q4Dump                              = json_encode($data);
        $startTime                           = microtime(true);
        $curlOptions                         = [];
        $curlOptions[CURLOPT_POST]           = true;
        $curlOptions[CURLOPT_POSTFIELDS]     = ($needBuildQuery)?http_build_query($data):$data;
        $curlOptions[CURLOPT_RETURNTRANSFER] = true;
        $curlOptions[CURLOPT_TIMEOUT]        = 30;
        $curlOptions[CURLOPT_CONNECTTIMEOUT] = 10;
        if ($extraCurlOptions !== []) {
            $curlOptions = array_replace($curlOptions, $extraCurlOptions);
        }

        $status          = 0;
        $headersResponse = '';

        $totalTime = 0;
        $response  = $this->execCurl($url, $curlOptions, $status, $headersResponse, $totalTime, $onTick);

         if (is_array($response)) {
             $error_name = $response['error'] ?? '';
             if ('expired_token' === $error_name) {
                 $this->updateToken();
                 // Обновляем параметры запроса:
                 if ($needBuildQuery) {
                     $data['auth']                    = $this->getAccessToken();
                     $curlOptions[CURLOPT_POSTFIELDS] = http_build_query($data);
                 } else {
                     // multipart (загрузка записи): тело нельзя прогонять через
                     // http_build_query — вместо файла ушла бы пустышка. Токен меняем в URL.
                     $url = $this->replaceUrlAuth($url, $this->getAccessToken());
                 }
                 // Передышка. Сохраняем требование к кол-ву запросов в секунду (2шт.)
                 usleep(500000);
                 // Отправляем запрос повторно:
                 $response = $this->execCurl($url, $curlOptions, $status, $headersResponse, $totalTime, $onTick);
                 // Проверяем наличие ошибки:
                 $error_name = $response['error'] ?? '';
             } elseif (in_array($error_name,['wrong_client','NO_AUTH_FOUND'], true)) {
                 $this->mainLogger->writeError($response, 'Fail REST response');
                 $this->mainLogger->writeError($this->SESSION, "$error_name: session: ");
                 $this->authFailureCount++;
             } elseif ('QUERY_LIMIT_EXCEEDED' === $error_name) {
                 $this->mainLogger->writeInfo('Too many requests. Sleeping 1s ... ');
                 sleep(1);
                 $response   = $this->execCurl($url, $curlOptions, $status, $headersResponse, $totalTime);
                 $error_name = $response['error'] ?? '';
             }elseif(!empty($response['result_error'])){
                 $this->mainLogger->writeInfo($response['result_error'], "RESPONSE-ERROR");
             }

             if (!empty($error_name)) {
                $this->mainLogger->writeError($response, 'Fail REST response');
            }
        }
        if(isset($data['cmd']) && is_array($data['cmd'])){
            $queues = $data['cmd'];
            unset($queues['event.get'], $queues['event.offline.get']);
            foreach ($queues as $index => $queue){
                [$apiKey] = explode('_', $index);
                if(!in_array($apiKey, [self::API_CRM_LIST_LEAD, self::API_CRM_LIST_CONTACT, self::API_CRM_LIST_COMPANY], true)){
                    continue;
                }
                if(empty($response['result']["result"][$index])){
                    unset($queues[$index]);
                }
            }

            if(!empty($queues)){
                foreach ($queues as $index => $queue){
                    if (!is_string($queue)) {
                        continue;
                    }
                    $query = [];
                    parse_str(parse_url(rawurldecode($queue), PHP_URL_QUERY) ?? '', $query);
                    unset($query['auth']);
                    $queues[$index] = $query;
                }
                $this->mainLogger->writeInfo($queues, 'REQUEST');
                $result = $response['result']["result"]??[];
                // Чистый массив перед выводом в лог: события не нужны для отладки CRM-листингов.
                if(is_array($result)){
                    foreach (['event.get', 'event.offline.get'] as $key){
                        if(isset($result[$key])){
                            unset($result[$key]);
                        }
                    }
                }
                if(empty($result)){
                    $this->mainLogger->writeError($response, 'EMPTY RESPONSE[result][result]');
                } else {
                    // На INFO — только summary (count/total/next/первый ID),
                    // полный payload — только на DEBUG. Защита от OOM при крупных
                    // crm.lead.list / crm.contact.list / crm.company.list.
                    $summary = $this->buildBatchResponseSummary($response, $result);
                    $this->mainLogger->writeInfo($summary, 'RESPONSE');
                    $this->mainLogger->writeDebug($response, 'RESPONSE-FULL');
                }
            }
        }
        $this->checkErrorInResponse($response, $status);
        $delta = microtime(true) - $startTime;
        if ($delta > 5 || $totalTime > 5) {
            $this->mainLogger->writeError($response, "Slow response. PHP time:{$delta}s, cURL time: {$totalTime}, url:{$url}, Data:$q4Dump, Response: ");
        }

        $this->mainLogger->rotate();
        return $response;
    }

    /**
     * Краткая сводка по batch-ответу для INFO-лога. Цель — оставить
     * информацию, достаточную для диагностики (что вернулось, сколько,
     * есть ли next, был ли total), не выгружая весь массив записей в память.
     *
     * @param array $response — полный ответ Bitrix24
     * @param array $result   — $response['result']['result'] (уже без event.*)
     * @return array
     */
    private function buildBatchResponseSummary(array $response, array $result): array
    {
        $summary = [
            'http_total'       => $response['total'] ?? null,
            'time'             => $response['time']['duration'] ?? null,
            'result_total'     => $response['result']['result_total'] ?? null,
            'result_next'      => $response['result']['result_next'] ?? null,
            'result_error'     => $response['result']['result_error'] ?? null,
            'commands'         => [],
        ];
        foreach ($result as $cmdKey => $cmdResult) {
            $entry = ['count' => null, 'first_id' => null, 'last_id' => null];
            if (is_array($cmdResult)) {
                $entry['count'] = count($cmdResult);
                $first = reset($cmdResult);
                $last  = end($cmdResult);
                if (is_array($first) && isset($first['ID'])) {
                    $entry['first_id'] = $first['ID'];
                }
                if (is_array($last) && isset($last['ID'])) {
                    $entry['last_id'] = $last['ID'];
                }
            } else {
                $entry['value'] = $cmdResult;
            }
            $summary['commands'][$cmdKey] = $entry;
        }
        // Срезаем пустые поля, чтобы лог оставался читаемым.
        foreach (['http_total', 'time', 'result_total', 'result_next', 'result_error'] as $k) {
            if ($summary[$k] === null || $summary[$k] === [] || $summary[$k] === '') {
                unset($summary[$k]);
            }
        }
        return $summary;
    }

    private function checkErrorInResponse(&$response, $status)
    {
        if ( ! is_array($response)) {
            if ($status === 0) {
                usleep(500000);
                $key        = "http_query_status_{$status}";
                $cache_data = $this->getCache($key);
                if (empty($cache_data)) {
                    $this->mainLogger->writeError("Fail HTTP. Status: {$status}. Can not connect to host.");
                    $this->saveCache($key, '1', 60);
                }
            } else {
                $this->mainLogger->writeError("Fail HTTP. Status: {$status}. Response: $response");
            }
            $response = [];
        }

    }

    /**
     * Выполнить запрос HTTP через CURL
     *
     * @param     $url
     * @param     $curlOptions
     * @param     $status
     * @param     $headers
     * @param float $time
     * @param callable|null $onTick Если задан, передача идёт через curl_multi и не
     *                              реже чем раз в 200 мс вызывается $onTick(). Возврат
     *                              false прерывает запрос. Нужно для долгих запросов
     *                              (загрузка записи): при блокирующем curl_exec воркер
     *                              не отвечает на ping, и Watchdog перезапускает его
     *                              через ~15 с. null — обычный блокирующий запрос.
     *
     * @return mixed
     */
    private function execCurl($url, $curlOptions, &$status = 0, &$headers = '', float &$time = 0, ?callable $onTick = null)
    {
        $curl = curl_init($url);
        curl_setopt_array($curl, $curlOptions);
        curl_setopt($curl, CURLOPT_HEADER, 1);

        $result = ($onTick === null) ? curl_exec($curl) : $this->execCurlWithTicks($curl, $onTick);

        $result      = (string)$result;
        $header_size = curl_getinfo($curl, CURLINFO_HEADER_SIZE);
        $headers     = substr($result, 0, $header_size);
        $response    = trim(substr($result, $header_size));

        $status = (int)curl_getinfo($curl, CURLINFO_HTTP_CODE);
        $time   += (float)curl_getinfo($curl, CURLINFO_TOTAL_TIME);
        $data   = json_decode($response, true);
        if ( ! $data) {
            // Передаем ответ "КАК ЕСТЬ".
            $data = $response;
        }

        return $data;
    }

    /**
     * Пауза между вызовами $onTick внутри долгого запроса или процесса.
     */
    private const TICK_INTERVAL = 0.2;

    /**
     * Сколько ждать ответ сервера после того, как тело запроса отправлено целиком.
     */
    private const UPLOAD_RESPONSE_WAIT_SECONDS = 180;

    /**
     * Передача через curl_multi с периодическим вызовом $onTick() (см. execCurl).
     * Запрос прерывается, если воркер должен завершиться, если байты не движутся
     * дольше UPLOAD_STALL_SECONDS или истёк общий лимит UPLOAD_MAX_SECONDS.
     *
     * @param          $curl
     * @param callable $onTick
     * @return string|false тело ответа либо false, если запрос прерван
     */
    private function execCurlWithTicks($curl, callable $onTick)
    {
        $multi = curl_multi_init();
        if ($multi === false) {
            return curl_exec($curl);
        }
        curl_multi_add_handle($multi, $curl);

        $uploadedOption = defined('CURLINFO_SIZE_UPLOAD_T') ? CURLINFO_SIZE_UPLOAD_T : CURLINFO_SIZE_UPLOAD;
        $expectedOption = defined('CURLINFO_CONTENT_LENGTH_UPLOAD_T')
            ? CURLINFO_CONTENT_LENGTH_UPLOAD_T : CURLINFO_CONTENT_LENGTH_UPLOAD;

        $startedAt      = microtime(true);
        $lastTickAt     = 0.0;
        $lastProgressAt = $startedAt;
        $lastBytes      = -1.0;
        $uploadDoneAt   = 0.0;
        $aborted        = false;
        $shutdown       = false;

        do {
            curl_multi_exec($multi, $running);
            if ($running === 0) {
                break;
            }
            $now = microtime(true);
            if (($now - $lastTickAt) >= self::TICK_INTERVAL) {
                $lastTickAt = $now;
                if (!$onTick()) {
                    $aborted  = true;
                    $shutdown = true;
                    break;
                }
            }
            $uploaded = (float)curl_getinfo($curl, $uploadedOption);
            $expected = (float)curl_getinfo($curl, $expectedOption);
            if ($uploaded > $lastBytes) {
                $lastBytes      = $uploaded;
                $lastProgressAt = $now;
            }
            if ($uploadDoneAt === 0.0 && $expected > 0.0 && $uploaded >= $expected) {
                // Тело отправлено, ждём ответ сервера: байты больше не растут,
                // поэтому с этой точки застой считаем отдельно.
                $uploadDoneAt = $now;
            }
            if (($now - $lastProgressAt) > self::UPLOAD_STALL_SECONDS
                || ($uploadDoneAt > 0.0 && ($now - $uploadDoneAt) > self::UPLOAD_RESPONSE_WAIT_SECONDS)
                || ($now - $startedAt) > self::UPLOAD_MAX_SECONDS) {
                $aborted = true;
                break;
            }
            if (curl_multi_select($multi, self::TICK_INTERVAL) === -1) {
                usleep((int)(self::TICK_INTERVAL * 1000000));
            }
        } while (true);

        $content = $aborted ? false : curl_multi_getcontent($curl);
        curl_multi_remove_handle($multi, $curl);
        curl_multi_close($multi);

        $summary = ' sent ' . (int)$lastBytes . ' bytes in ' . round(microtime(true) - $startedAt) . ' s.';
        if ($shutdown) {
            $this->mainLogger->writeInfo('Upload interrupted by worker shutdown.' . $summary);
        } elseif ($aborted) {
            $this->mainLogger->writeError('Upload aborted by timeout.' . $summary);
        }
        return $content;
    }

    /**
     * Подменяет access-токен в URL (параметр auth) либо добавляет его.
     * Нужно для upload-ссылки записи: токен в неё зашит на момент attachRecord,
     * а повтор загрузки может случиться уже после ротации токена.
     *
     * @param string $url
     * @param string $token
     * @return string
     */
    private function replaceUrlAuth(string $url, string $token): string
    {
        if ($token === '') {
            return $url;
        }
        $replacement = 'auth=' . rawurlencode($token);
        if (strpos($url, 'auth=') !== false) {
            return preg_replace('/([?&])auth=[^&]*/', '$1' . $replacement, $url, 1) ?? $url;
        }
        return $url . (strpos($url, '?') === false ? '?' : '&') . $replacement;
    }

    /**
     * Возвращает значение access_token.
     *
     * @return string
     */
    public function getAccessToken(): string
    {
        return $this->SESSION['access_token'] ?? '';
    }

    public function getAuthFailureCount(): int
    {
        return $this->authFailureCount;
    }

    /** Возвращает данные из кэш.
     *
     * @param $cacheKey
     *
     * @return mixed|null
     */
    public function getCache($cacheKey)
    {
        $value = null;
        $data = CacheManager::getCacheData($cacheKey);
        if(!empty($data) && isset($data[0])){
            $value = $data[0];
        }
        return $value;
    }

    /**
     * Функции взаимодействия с API.
     */

    /**
     * Сохраняет даныне в кэш.
     *
     * @param string $cacheKey ключ
     * @param mixed  $resData  данные
     * @param int    $ttl      время жизни кеша
     */
    public function saveCache(string $cacheKey, $resData, int $ttl = 3600): void
    {
        CacheManager::setCacheData($cacheKey, [$resData], $ttl);
    }

    /**
     * Номер отключён в «Фильтре по пользователям» (disabled=1) → полностью
     * исключён из интеграции (ни register, ни карточка, ни лид, включая
     * пропущенные). Единая точка для всех гейтов (actionCreateCdr,
     * actionCompleteCdr, hangup-finish): проверяет и прямой внутренний номер,
     * и mobile/work-номер, смапленный на отключённый внутренний (UF_PHONE_INNER).
     *
     * @param string $num внутренний номер или mobile/work-номер участника
     * @return bool
     */
    public function isNumberDisabled(string $num): bool
    {
        if ($num === '') {
            return false;
        }
        if (isset($this->disabledNumbers[$num])) {
            return true;
        }
        $shotNum = $this->mobile_numbers[self::getPhoneIndex($num)]['UF_PHONE_INNER'] ?? '';
        return $shotNum !== '' && isset($this->disabledNumbers[$shotNum]);
    }

    /**
     * Обновление данных сессии.
     *
     * @param $query_data
     */
    private function updateSessionData($query_data): void
    {
        $query_data["ts"] = time();
        $this->SESSION    = $query_data;
        $this->authFailureCount = 0;

        /** @var ModuleBitrix24Integration $data */
        $data = ConnectorDb::invoke(ConnectorDb::FUNC_GET_GENERAL_SETTINGS);
        if ($data === null) {
            return;
        }
        $data->session = json_encode($this->SESSION, JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES);
        ConnectorDb::invoke(ConnectorDb::FUNC_UPDATE_GENERAL_SETTINGS, [(array)$data], true, 10);
        CacheManager::setCacheData('access_token', $this->SESSION, 3600);
    }

    /**
     * Подписаться на события.
     *
     * @return bool
     */
    public function eventsBind(): bool
    {
        // После ACCESS_DENIED не долбим REST каждым циклом (~10 с): у клиента без
        // прав администратора выходило ~1900 неудачных batch за 6 часов. Права
        // меняются редко — переподписка раз в EVENTS_BIND_RETRY_DELAY достаточна.
        if (time() < $this->eventsBindRetryAfter) {
            return false;
        }

        $eventResults = $this->eventGet();

        usleep(500000);
        $binds  = $eventResults['result']['result']['event.get'] ?? [];
        static $subscriptionsLogged = false;
        if (!$subscriptionsLogged) {
            $this->mainLogger->writeInfo(json_encode($binds, JSON_UNESCAPED_UNICODE), 'event.get subscriptions');
            $subscriptionsLogged = true;
        }
        $events = [];
        foreach ($binds as $bind) {
            $events[] = $bind['event'];
        }
        $arg = [];
        $eventsAll = [
            'OnExternalCallStart',
            'OnExternalCallBackStart',
            'onCrmLeadUpdate',
            'onCrmCompanyUpdate',
            'onCrmContactUpdate',
            'onCrmContactDelete',
            'onCrmCompanyDelete',
            'onCrmLeadDelete',
        ];
        foreach ($eventsAll as $event){
            if (!in_array(strtoupper($event), $events, true)) {
                $paramsCallBack                 = [
                    "event_type" => 'offline',
                    "event"      => $event,
                    "auth"       => $this->getAccessToken(),
                ];
                $arg[$event] = 'event.bind?' . http_build_query($paramsCallBack);
            }
        }
        if (!empty($arg)) {
            $this->mainLogger->writeInfo('Update event binding...');
            $arg      = array_merge($arg, $this->eventOfflineGet());
            $response = $this->sendBatch($arg);
            $errors   = $response['result']['result_error'] ?? [];
            $result   = empty($errors);
            $this->handleEventsBindErrors(is_array($errors) ? $errors : []);
        } else {
            $result = true;
        }

        return $result;
    }

    /**
     * Реакция на ошибки подписки на события: ACCESS_DENIED означает, что
     * приложение авторизовано не администратором — повторами не лечится,
     * поэтому берём часовую паузу и один раз объясняем причину в логе.
     *
     * @param array $errors result_error ответа batch
     * @return void
     */
    private function handleEventsBindErrors(array $errors): void
    {
        $denied = false;
        foreach ($errors as $error) {
            if (is_array($error) && strtoupper((string)($error['error'] ?? '')) === 'ACCESS_DENIED') {
                $denied = true;
                break;
            }
        }
        if (!$denied) {
            $this->eventsBindDeniedLogged = false;
            return;
        }
        $this->eventsBindRetryAfter = time() + self::EVENTS_BIND_RETRY_DELAY;
        if (!$this->eventsBindDeniedLogged) {
            $this->eventsBindDeniedLogged = true;
            $this->mainLogger->writeError(
                'event.bind: ACCESS_DENIED — offline events require administrator access rights. '
                . 'Authorize the application under a Bitrix24 administrator. Next attempt in '
                . intdiv(self::EVENTS_BIND_RETRY_DELAY, 60) . ' minutes.'
            );
        }
    }

    /**
     * Получение подписок на события.
     *
     * @return array
     */
    private function eventGet(): array
    {
        $params           = [
            "auth" => $this->getAccessToken(),
        ];
        $arg["event.get"] = 'event.get?' . http_build_query($params);

        return $this->sendBatch($arg);
    }

    /**
     * Загрузка записи разговора на портал по upload-ссылке из attachRecord.
     *
     * Единственная точка конвертации записей. Вызывается только из UploaderB24:
     * в HTTP-воркере нельзя полагаться на код возврата exec() — там стоит
     * pcntl_signal(SIGCHLD, SIG_IGN), и код всегда равен -1.
     *
     * @param string        $targetUrl
     * @param string        $filename путь к записи на диске
     * @param string        $format   целевой формат для источника, который Bitrix24 не
     *                                принимает (webm): 'mp3' или 'wav'. Должен совпадать
     *                                с расширением FILENAME из attachRecord.
     * @param callable|null $onTick   см. execCurl()
     * @return array ответ B24 либо массив с описанием ошибки в 'error'
     */
    public function uploadRecord($targetUrl, $filename, string $format = 'mp3', ?callable $onTick = null): array
    {
        if (!file_exists($filename)) {
            return [];
        }
        $uploadFile = $filename;
        $tmpFile    = '';
        $ext        = strtolower(pathinfo($filename, PATHINFO_EXTENSION));
        if (!in_array($ext, ['mp3', 'wav'], true)) {
            // При любой неудаче конвертации исходник не отправляем: Bitrix24 его
            // всё равно отвергнет («Неверный тип файла»).
            $tmpFile = $this->convertRecordForUpload($filename, $format, $onTick);
            if ($tmpFile === '') {
                return [
                    'error'             => 'convert_failed',
                    'error_description' => "record conversion to $format failed, upload aborted",
                ];
            }
            $uploadFile = $tmpFile;
        }
        try {
            $post = ['file' => curl_file_create($uploadFile)];
            // Общий лимит curl снят: у долгой загрузки свои пределы в execCurlWithTicks().
            $result = $this->query($targetUrl, $post, false, [CURLOPT_TIMEOUT => 0], $onTick);
        } finally {
            if ($tmpFile !== '' && file_exists($tmpFile)) {
                unlink($tmpFile);
            }
        }
        return $result;
    }

    /**
     * Конвертирует запись в формат, который принимает Bitrix24 (mp3 или wav).
     *
     * В отличие от прежнего exec() процесс ffmpeg ожидается с вызовами $onTick:
     * конвертация длинного разговора занимает десятки секунд, и воркер всё это
     * время должен отвечать на ping. Временный файл — на диске хранения, а не в /tmp
     * (там tmpfs, то есть оперативная память).
     *
     * @param string        $filename исходная запись
     * @param string        $format   'mp3' | 'wav'
     * @param callable|null $onTick
     * @return string путь к готовому файлу либо '' при неудаче
     */
    private function convertRecordForUpload(string $filename, string $format, ?callable $onTick): string
    {
        $caps = $this->getFfmpegCaps();
        if (!$caps['found']) {
            $this->mainLogger->writeError("Cannot convert record '$filename': ffmpeg not found.");
            return '';
        }
        $format = ($format === 'wav') ? 'wav' : 'mp3';
        if ($format === 'mp3' && !$caps['mp3']) {
            // Задача пришла с FILENAME=*.mp3, а кодировщика нет. Отправить wav нельзя:
            // расширение в attachRecord уже объявлено.
            $this->mainLogger->writeError("Cannot convert record '$filename': ffmpeg has no libmp3lame encoder.");
            return '';
        }

        $tmpDir = rtrim(Directories::getDir(Directories::CORE_TEMP_DIR), '/') . '/b24_records';
        if (!is_dir($tmpDir) && !@mkdir($tmpDir, 0777, true) && !is_dir($tmpDir)) {
            $this->mainLogger->writeError("Cannot create temp directory '$tmpDir' for record conversion.");
            return '';
        }
        $base    = pathinfo($filename, PATHINFO_FILENAME);
        $tmpFile = $tmpDir . '/' . $base . '.' . $format;
        $errFile = $tmpDir . '/' . $base . '.ffmpeg.log';
        @unlink($tmpFile);
        @unlink($errFile);

        if ($format === 'wav') {
            // Телефонный диапазон, моно: стерео 48 кГц дало бы ~690 МБ на час разговора.
            $codecOptions = '-codec:a pcm_s16le -ar 8000 -ac 1';
        } else {
            $codecOptions = '-codec:a libmp3lame -b:a 64k';
        }
        $command = escapeshellarg($caps['path'])
            . ' -hide_banner -loglevel error -nostats -i ' . escapeshellarg($filename)
            . ' -vn -y ' . $codecOptions . ' ' . escapeshellarg($tmpFile);

        $startedAt = microtime(true);
        $process   = @proc_open(
            $command,
            [
                0 => ['file', '/dev/null', 'r'],
                1 => ['file', '/dev/null', 'w'],
                2 => ['file', $errFile, 'w'],
            ],
            $pipes
        );
        if ($process === false) {
            $this->mainLogger->writeError("Cannot start ffmpeg: $command");
            return '';
        }
        // null — процесс прерван (завершение воркера или лимит времени).
        $exitCode    = $this->waitForProcess($process, self::CONVERT_MAX_SECONDS, $onTick);
        $errorOutput = trim((string)@file_get_contents($errFile));
        @unlink($errFile);
        $elapsed = round(microtime(true) - $startedAt, 1);

        clearstatcache(true, $tmpFile);
        $resultSize = file_exists($tmpFile) ? (int)filesize($tmpFile) : 0;
        if ($exitCode !== 0 || $resultSize === 0) {
            if (file_exists($tmpFile)) {
                unlink($tmpFile);
            }
            $this->mainLogger->writeError(
                "ffmpeg convert failed (exit " . var_export($exitCode, true) . ", {$elapsed}s): " . $errorOutput
            );
            return '';
        }
        $sourceExt = strtolower(pathinfo($filename, PATHINFO_EXTENSION));
        $this->mainLogger->writeInfo(
            "Record converted for upload: $sourceExt -> $format, "
            . filesize($filename) . ' -> ' . $resultSize . " bytes in {$elapsed}s."
        );
        return $tmpFile;
    }

    /**
     * Ожидает завершения процесса, вызывая $onTick() раз в TICK_INTERVAL.
     *
     * @param               $process    дескриптор proc_open()
     * @param int           $maxSeconds
     * @param callable|null $onTick
     * @return int|null код возврата процесса; null — процесс прерван
     */
    private function waitForProcess($process, int $maxSeconds, ?callable $onTick): ?int
    {
        $startedAt  = microtime(true);
        $lastTickAt = 0.0;
        while (true) {
            $status = proc_get_status($process);
            if (!$status['running']) {
                // Код возврата достоверен только в первом вызове после завершения.
                return (int)$status['exitcode'];
            }
            $now = microtime(true);
            if (($now - $lastTickAt) >= self::TICK_INTERVAL) {
                $lastTickAt = $now;
                if ($onTick !== null && !$onTick()) {
                    $this->killProcess($process);
                    return null;
                }
                if (($now - $startedAt) > $maxSeconds) {
                    $this->killProcess($process);
                    return null;
                }
            }
            usleep(100000);
        }
    }

    /**
     * Завершает процесс и дожидается его смерти.
     * @param $process
     * @return void
     */
    private function killProcess($process): void
    {
        @proc_terminate($process, 9);
        @proc_close($process);
    }

    /**
     * Определяет, чем конвертировать записи: есть ли ffmpeg и кодировщик libmp3lame.
     * Результат кешируется в Redis на час и в памяти процесса, поэтому probing
     * выполняется редко и в любом воркере.
     *
     * @return array ['found' => bool, 'mp3' => bool, 'path' => string]
     */
    private function getFfmpegCaps(): array
    {
        if ($this->ffmpegCaps !== null) {
            return $this->ffmpegCaps;
        }
        $cached = $this->getCache(self::FFMPEG_CAPS_CACHE_KEY);
        if (is_array($cached) && isset($cached['v'], $cached['found'], $cached['mp3'], $cached['path'])) {
            $this->ffmpegCaps = $cached;
            return $this->ffmpegCaps;
        }
        $this->ffmpegCaps = $this->probeFfmpeg();
        $this->saveCache(self::FFMPEG_CAPS_CACHE_KEY, $this->ffmpegCaps, 3600);
        return $this->ffmpegCaps;
    }

    /**
     * @return array см. getFfmpegCaps()
     */
    private function probeFfmpeg(): array
    {
        $caps = ['v' => 1, 'found' => false, 'mp3' => false, 'path' => ''];
        // Util::which() возвращает само имя команды, если бинарника нет в PATH.
        $path = Util::which('ffmpeg');
        if ($path === '' || !is_executable($path)) {
            return $caps;
        }
        $caps['path'] = $path;
        $output = [];
        // Код возврата не смотрим намеренно: в HTTP-воркере exec() всегда даёт -1.
        exec(escapeshellarg($path) . ' -hide_banner -encoders 2>/dev/null', $output);
        if ($output === []) {
            // Бинарник есть, но не запускается (битая сборка) — считаем его отсутствующим.
            return $caps;
        }
        $caps['found'] = true;
        $caps['mp3']   = (bool)preg_grep('/\blibmp3lame\b/', $output);
        return $caps;
    }

    /**
     * Формат, в котором запись будет отправлена в Bitrix24.
     *
     * Bitrix24 принимает только mp3 и wav, поэтому webm нужно конвертировать, а
     * расширение FILENAME в attachRecord обязано совпадать с реальным форматом:
     * формат выбирается здесь, до запроса uploadUrl.
     *
     * @return string 'mp3' или 'wav'; '' — конвертация невозможна
     */
    private function getRecordUploadFormat(): string
    {
        $caps = $this->getFfmpegCaps();
        if ($caps['found']) {
            return $caps['mp3'] ? 'mp3' : 'wav';
        }
        // Одно сообщение в час, а не на каждый звонок.
        $noticeKey = 'record_ffmpeg_missing';
        if (empty($this->getCache($noticeKey))) {
            $this->saveCache($noticeKey, true, 3600);
            $this->mainLogger->writeError(
                'ffmpeg is not installed: recordings cannot be converted to mp3/wav and will not be attached to Bitrix24 calls.'
            );
        }
        return '';
    }

    /**
     * Отправка пакета запросов. За раз не более 50ти.
     *
     * @param $cmd
     *
     * @return array
     */
    public function sendBatch($cmd): array
    {
        if (count($cmd) === 0) {
            return [];
        }
        $url    = "https://{$this->portal}/rest/batch";
        $params = [
            "auth" => $this->getAccessToken(),
            "halt" => 0,
            "cmd"  => $cmd,
        ];
        return $this->query($url, $params);
    }

    public function getCompanyContacts($id): array
    {
        $paramsCallBack = [
            "id" => $id,
            "auth"  => $this->getAccessToken(),
        ];
        $arg[Bitrix24Integration::API_CRM_COMPANY_CONTACT."_".$id] = Bitrix24Integration::API_CRM_COMPANY_CONTACT.'?' . http_build_query($paramsCallBack);
        return $arg;
    }

    public function getContactCompany($id): array
    {
        $paramsCallBack = [
            "id" => $id,
            "auth"  => $this->getAccessToken(),
        ];
        $arg[Bitrix24Integration::API_CRM_CONTACT_COMPANY."_".$id] = Bitrix24Integration::API_CRM_CONTACT_COMPANY.'?' . http_build_query($paramsCallBack);
        return $arg;
    }

    /**
     * Формирование команды для получения событий.
     *
     * @return mixed
     */
    public function eventOfflineGet()
    {
        $paramsCallBack           = [
            "limit" => '100',
            "auth"  => $this->getAccessToken(),
        ];
        $arg["event.offline.get"] = 'event.offline.get?' . http_build_query($paramsCallBack);

        return $arg;
    }

    /**
     * Модули: Выполнение к-либо действия.
     *
     * @param $req_data
     *
     * @return array
     */
    public function handleEvent($req_data): array
    {
        $result = [
            'result' => 'ERROR',
            'data'   => $req_data,
        ];
        $this->mainLogger->writeInfo($req_data);
        $event = $req_data['event']??[];
        if ('ONEXTERNALCALLSTART' === $req_data['event']['EVENT_NAME']) {
            $delta = time() - strtotime($event['TIMESTAMP_X']);
            if ($delta > 15) {
                $this->mainLogger->writeInfo(
                    "An outdated response was received {$delta}s: " . json_encode($event)
                );
            }
            $FROM_USER_ID = $req_data['data']['USER_ID'];
            $dst          = $req_data['data']['PHONE_NUMBER'];

            // Повторный вызов на тот же номер возможен только через N секунд.
            $cache_key = 'tmp5_' . __FUNCTION__ . "_{$FROM_USER_ID}_$dst";
            $res_data  = $this->getCache($cache_key);
            if ($res_data !== null) {
                $this->mainLogger->writeInfo("Repeated calls to the number $dst are possible in N seconds ");

                return $result;
            }
            $this->saveCache($cache_key, $res_data, 5);

            $phone_data = $this->b24GetPhones($FROM_USER_ID);
            if ( ! empty($phone_data['peer_number'])) {
                $data         = [
                    'CALL_ID'      => $req_data['data']['CALL_ID'],
                    'USER_ID'      => $req_data['data']['USER_ID'],
                    'PHONE_NUMBER' => $req_data['data']['PHONE_NUMBER'],
                ];
                $pre_call_key = "tmp5_{$phone_data['peer_number']}_" . self::getPhoneIndex($req_data['data']['PHONE_NUMBER']);
                $this->saveCache($pre_call_key, $data, 5);
                $PHONE_NUMBER = preg_replace("/[^0-9+]/", '', urldecode($req_data['data']['PHONE_NUMBER']));
                $data         = [
                    'CRM_ENTITY_TYPE' => $req_data['data']['CRM_ENTITY_TYPE'],
                    'CRM_ENTITY_ID'   => $req_data['data']['CRM_ENTITY_ID'],
                    'PHONE_NUMBER'    => $PHONE_NUMBER,
                ];
                $pre_call_key = "tmp5_ONEXTERNALCALLBACKSTART_" . self::getPhoneIndex($PHONE_NUMBER);
                $this->saveCache($pre_call_key, $data, 5);

                $peerNumber = (string)$phone_data['peer_number'];
                $this->originateWithReconnect(
                    static function () use ($peerNumber, $PHONE_NUMBER) {
                        return Util::amiOriginate($peerNumber, '', $PHONE_NUMBER);
                    },
                    "ONEXTERNALCALLSTART: originate from user {$FROM_USER_ID} <{$peerNumber}> to $dst"
                );
            }else{
                $this->mainLogger->writeInfo('User: '.$FROM_USER_ID." - ".json_encode($req_data));
            }
        } elseif ('ONEXTERNALCALLBACKSTART' === $req_data['event']['EVENT_NAME']) {
            $PHONE_NUMBER = preg_replace("/[^0-9+]/", '', urldecode($req_data['data']['PHONE_NUMBER']));
            $data         = [
                'CRM_ENTITY_TYPE' => $req_data['data']['CRM_ENTITY_TYPE'],
                'CRM_ENTITY_ID'   => $req_data['data']['CRM_ENTITY_ID'],
                'PHONE_NUMBER'    => $PHONE_NUMBER,
            ];
            $pre_call_key = "tmp5_ONEXTERNALCALLBACKSTART_" . self::getPhoneIndex($PHONE_NUMBER);
            $this->saveCache($pre_call_key, $data, 5);

            if(empty($this->queueUid)){
                $this->mainLogger->writeInfo("ONEXTERNALCALLBACKSTART: default action for incoming rout is not queue)");
            }else{
                $channel        = "Local/{$this->queueExtension}@internal-originate";
                $variable       = "pt1c_cid={$PHONE_NUMBER},SRC_QUEUE={$this->queueUid}";
                $this->originateWithReconnect(
                    static function () use ($channel, $PHONE_NUMBER, $variable) {
                        return Util::getAstManager('off')->Originate(
                            $channel, $PHONE_NUMBER, 'all_peers', '1', null, null, null, null, $variable, null, true
                        );
                    },
                    "ONEXTERNALCALLBACKSTART: originate from queue {$this->queueExtension} to {$PHONE_NUMBER}"
                );
            }
        }

        return $result;
    }

    /**
     * Originate через общее AMI-соединение процесса с одним переподключением.
     *
     * Соединение `off` берётся из shared DI-сервиса и живёт столько же, сколько
     * воркер. После рестарта Asterisk (у клиентов — ежедневно ночью) его сокет
     * мёртв, а `AsteriskManager::sendRequest()`, через который идёт Originate,
     * сам не переподключается и молча возвращает []. `Util::getAstManager()`
     * отдаёт тот же мёртвый экземпляр. Итог — click-to-call не работает до
     * рестарта воркера (его и вызывала «ручная авторизация»).
     *
     * `sendRequestTimeout()` ядра переподключает закрытый сокет сам
     * (`connectDefault()`), поэтому Ping возвращает к жизни тот же shared-объект.
     *
     * Повтор — только если соединение действительно мёртвое (`isConnected()`
     * false: ядро закрывает сокет при EOF/ошибке чтения). Пустой ответ бывает и
     * при таймауте чтения на живом сокете — тогда Asterisk команду мог получить,
     * и повтор дал бы второй звонок оператору и клиенту. На Error не повторяем
     * по той же причине. В ядрах без `isConnected()` (до 2026.4) таймаут от
     * мёртвого сокета не отличить — там только запись FAILED в лог.
     *
     * @param callable $send возвращает ответ AMI (в старых ядрах без типа)
     * @param string            $what  описание вызова для лога
     * @return array ответ AMI
     */
    private function originateWithReconnect(callable $send, string $what): array
    {
        $response = $send();
        if (!is_array($response) || $response === []) {
            $am = Util::getAstManager('off');
            if (method_exists($am, 'isConnected') && !$am->isConnected()) {
                $ping = $am->sendRequestTimeout('Ping');
                $this->mainLogger->writeInfo(
                    "$what: AMI connection lost, reconnect: " . (($ping['Response'] ?? '') === 'Success' ? 'ok' : 'failed')
                );
                $response = $send();
            }
        }
        if (!is_array($response)) {
            $response = [];
        }
        if (($response['Response'] ?? '') === 'Success') {
            $this->mainLogger->writeInfo("$what: queued");
        } else {
            $this->mainLogger->writeError("$what: FAILED, AMI response: " . json_encode($response, JSON_UNESCAPED_UNICODE));
        }

        return $response;
    }

    /**
     * Получение массива пользователей. Ключ массива - номер телефона пользователея.
     *
     * @param null $user_id
     *
     * @return array
     */
    public function b24GetPhones($user_id = null): array
    {
        $data       = [];
        $users_list = $this->userGet();

        if ( ! isset($users_list['result']) || ! is_array($users_list['result'])) {
            return $data;
        }
        if ($user_id) {
            foreach ($users_list['result'] as $value) {
                if ($value['ID'] === $user_id) {
                    $peer_number = preg_replace('/(\D)/', '', $value['UF_PHONE_INNER']??'');
                    $peer_mobile = preg_replace('/(\D)/', '', $value['PERSONAL_MOBILE']??'');

                    // Проверим, существуют ли номера в разрешенных.
                    /** @var Extensions $ext_data */
                    $ext_data    = Extensions::findFirst("number={$peer_number}");
                    $peer_number = $ext_data !== null ? $ext_data->number : '';

                    if ( ! empty($peer_mobile)) {
                        $p_key = self::getPhoneIndex($peer_mobile);
                        /** @var Extensions $exten_mobile */
                        $exten_mobile = Extensions::findFirst("number LIKE '%{$p_key}'");
                        $peer_mobile  = $exten_mobile !== null ? $exten_mobile->number : '';
                    }

                    // Подготавливаем ответ.
                    $data = [
                        'peer_mobile' => $peer_mobile,
                        'peer_number' => $peer_number,
                    ];
                    break;
                }
            }
        } else {
            // Сохраняем предыдущий снимок до полной перестройки:
            // если новый ответ user.get окажется пустым/некорректным,
            // безопасно восстановим состояние и не перетрем кеш.
            $prevInner  = $this->inner_numbers;
            $prevMobile = $this->mobile_numbers;
            $pbx_numbers = $this->getPbxNumbers();
            $this->inner_numbers  = [];
            $this->mobile_numbers = [];
            $this->b24Users = [];
            foreach ($users_list['result'] as $value) {
                $user                    = [];
                $user['NAME']            = '' . ($value['NAME'] ?? '') . ' ' . ($value['LAST_NAME'] ?? '');
                $user['ID']              = $value['ID'];
                $user['PERSONAL_MOBILE'] = preg_replace('/(\D)/', '', $value['PERSONAL_MOBILE']??'');
                $user['WORK_PHONE']      = preg_replace('/(\D)/', '', $value['WORK_PHONE']??'');
                $user['EMAIL']           = $value['EMAIL'] ?? '';
                $user['UF_PHONE_INNER']  = preg_replace('/(\D)/', '', $value['UF_PHONE_INNER']??'');

                // Не индексируем пользователей с пустым ключом: иначе все «безномерные»
                // (UF_PHONE_INNER/PERSONAL_MOBILE/WORK_PHONE пустой или нечисловой)
                // перезаписывают друг друга под ключом "" и любой звонок без
                // явного маппинга (например, на voicemail) будет приземляться
                // на «последнего созданного пользователя без UF_PHONE_INNER».
                if (!empty($user['PERSONAL_MOBILE'])) {
                    $mobile_key = self::getPhoneIndex($user['PERSONAL_MOBILE']);
                    if ($mobile_key !== '') {
                        $this->mobile_numbers[$mobile_key] = $user;
                    }
                }
                if (!empty($value['WORK_PHONE'])) {
                    $mobile_key = self::getPhoneIndex($user['WORK_PHONE']);
                    if ($mobile_key !== '') {
                        $this->mobile_numbers[$mobile_key] = $user;
                    }
                }
                if(isset($pbx_numbers[$user['UF_PHONE_INNER']])){
                    $mobile_key = self::getPhoneIndex($pbx_numbers[$user['UF_PHONE_INNER']]);
                    if ($mobile_key !== '') {
                        $this->mobile_numbers[$mobile_key] = $user;
                    }
                }
                if (!empty($user['UF_PHONE_INNER'])) {
                    $this->inner_numbers[$user['UF_PHONE_INNER']] = $user;
                }
                $this->b24Users[$value['ID']] = $user['UF_PHONE_INNER'];
            }

            $data = $this->mobile_numbers;

            // Защита от обнуления кеша при сбое user.get: если новый снимок
            // пустой, оставляем предыдущий. Без этого один неудачный запрос к
            // B24 «прячет» всех операторов на следующем 5-минутном тике AMI.
            if (empty($this->inner_numbers) && !empty($prevInner)) {
                $this->logger->writeError('b24GetPhones: empty inner_numbers built, restoring previous snapshot. prev_count=' . count($prevInner));
                $this->inner_numbers  = $prevInner;
                $this->mobile_numbers = $prevMobile;
                $data = $this->mobile_numbers;
                return $data;
            }

            // Лог диффа: какие внутренние номера пропали/появились между
            // снимками. Полезно для постфактум-разбора кейсов "оператора
            // временно не было в карте".
            $addedKeys   = array_diff(array_keys($this->inner_numbers), array_keys($prevInner));
            $removedKeys = array_diff(array_keys($prevInner), array_keys($this->inner_numbers));
            if (!empty($prevInner) && (!empty($addedKeys) || !empty($removedKeys))) {
                $added = [];
                foreach ($addedKeys as $k) {
                    $added[] = ['inner' => $k, 'id' => $this->inner_numbers[$k]['ID'] ?? '', 'name' => $this->inner_numbers[$k]['NAME'] ?? ''];
                }
                $removed = [];
                foreach ($removedKeys as $k) {
                    $removed[] = ['inner' => $k, 'id' => $prevInner[$k]['ID'] ?? '', 'name' => $prevInner[$k]['NAME'] ?? ''];
                }
                $this->logger->writeInfo(['added' => $added, 'removed' => $removed], 'inner_numbers_diff');
            }

            $this->saveCache('inner_numbers', $this->inner_numbers);
            $this->saveCache('mobile_numbers', $this->mobile_numbers);
            // Долгоживущий fallback (по аналогии с userGet_LONG).
            // Используется AMI-воркером, если основной кеш протух/пуст.
            $this->saveCache('inner_numbers_LONG',  $this->inner_numbers,  7 * 24 * 3600);
            $this->saveCache('mobile_numbers_LONG', $this->mobile_numbers, 7 * 24 * 3600);
        }

        return $data;
    }

    private function getPbxNumbers():array
    {
        $pbx_numbers = $this->getCache('pbx_numbers');

        if($pbx_numbers){
            return $pbx_numbers;
        }
        $pbx_numbers = [];
        /** @var Manager $manager */
        $manager = $this->di->get('modelsManager');
        $parameters = [
            'models'     => [
                'ExtensionsSip' => Extensions::class,
            ],
            'conditions' => 'ExtensionsSip.type = :typeSip:',
            'bind'                => ['typeSip' => Extensions::TYPE_SIP,'typeExternal' => Extensions::TYPE_EXTERNAL],
            'columns'    => [
                'number'         => 'ExtensionsSip.number',
                'mobile'         => 'ExtensionsExternal.number',
                'userid'         => 'ExtensionsSip.userid',
            ],
            'order'      => 'number',
            'joins'      => [
                'ExtensionsExternal' => [
                    0 => Extensions::class,
                    1 => 'ExtensionsSip.userid = ExtensionsExternal.userid AND ExtensionsExternal.type = :typeExternal:',
                    2 => 'ExtensionsExternal',
                    3 => 'INNER',
                ],
            ],
        ];
        $query  = $manager->createBuilder($parameters)->getQuery();
        $result = $query->execute()->toArray();
        foreach ($result as $data){
            $pbx_numbers[$data['number']] = $data['mobile'];
        }
        $this->saveCache('pbx_numbers', $pbx_numbers, 60);
        return $pbx_numbers;
    }

    /**
     * Получение списка пользователей.
     * @param bool $fromCache
     * @return array
     */
    public function userGet(bool $fromCache = false): array
    {
        // Пробуем получить кэшированные записи
        if($this->mainProcess === false){
            $res_data = max($this->getCache(__FUNCTION__."_LONG"), $this->getCache(__FUNCTION__));
        }else{
            $res_data = $this->getCache(__FUNCTION__);
        }
        if ($fromCache === false && $res_data === null && !empty($this->portal)) {
            // Кэш не пуст / истекло время жизни.
            $url      = 'https://' . $this->portal . '/rest/user.get';

            $next   = 0;
            $params = [
                'auth'  => $this->getAccessToken(),
                'start' => $next,
                'FILTER' => ['ACTIVE' => true]
            ];
            // Выполняем первичный запрос. В нем станет ясно количество сотрудников.
            $data  = $this->query($url, $params);
            $total = $data['total'] ?? 0;
            // В одну выборку попадают максимум 50 сотрудников.
            $next = $data['next'] ?? $total;
            $step = 0;
            if (isset($data['result'])) {
                $res_data[] = $data['result'];
                // Размер шага определяем размером первой выборки.
                $step = count($data['result']);
            }
            $arg = [];
            // $step==0 при total>0 (result пуст, но total>0) — иначе while ниже
            // зациклится, наращивая $arg до исчерпания памяти и краха воркера.
            if ($step > 0) {
                while ($next < $total) {
                    // Пользователей больше 50ти, формируем пакетный запрос к b24.
                    $arg["userGet_$next"] = 'user.get?' . http_build_query(["start" => (string)$next, 'FILTER' => ['ACTIVE' => true]]);
                    $next                 += $step;
                }
            }
            // Пакет запросов сформирован, отправляем.
            // B24 допускает не более 50 команд в одном batch. При большом числе
            // сотрудников (> ~2500, т.е. > 50 страниц user.get) единый batch
            // отвергается с ERROR_BATCH_LENGTH_EXCEEDED, из-за чего карта
            // inner_numbers строится по неполным данным (см. forum #5150).
            // Число команд = число страниц (~total/50), так что чанков по 50 команд
            // на реальных порталах единицы — блокирующих round-trip'ов немного.
            $batchSize   = 50;
            $response    = [];
            $batchFailed = false;
            $batchError  = null; // ответ первого сбойного чанка — для диагностики
            foreach (array_chunk($arg, $batchSize, true) as $chunk) {
                $response  = $this->sendBatch($chunk);
                $resultMap = $response['result']['result'] ?? [];
                $errorMap  = $response['result']['result_error'] ?? [];
                if (!is_array($resultMap)) {
                    $resultMap = [];
                }
                // Сбой чанка определяем по ЯВНЫМ сигналам ошибки, а не по
                // отсутствию ключа: top-level error, per-command result_error
                // (halt=0) или структурно пустой/битый ответ на непустой запрос.
                // Пустая страница [] присутствует ключом в result и сбоем НЕ
                // считается (B24 умеет завышать total) — иначе refresh замёрз бы.
                if (!empty($response['error']) || !empty($errorMap) || empty($resultMap)) {
                    $batchFailed = true;
                    // Безопасная сводка (result_error/total/next/счётчики) — как
                    // при логировании batch на строке 452 — чтобы при заморозке
                    // refresh было видно, какая именно страница упала. Top-level
                    // error лежит вне result, поэтому его отдаём как есть.
                    $batchError  = !empty($response['error'])
                        ? $response['error']
                        : $this->buildBatchResponseSummary($response, $resultMap);
                    // Остальные чанки всё равно будут отброшены cache-гейтом
                    // (!$batchFailed) — не тратим блокирующие round-trip'ы.
                    break;
                }
                foreach ($resultMap as $res) {
                    if (!empty($res)) {
                        // Собираем результат в массив.
                        $res_data[] = $res;
                    }
                }
            }
            // Сохраняем в кэше. Если ответ b24 пустой — НЕ перетираем
            // предыдущий снимок: иначе при разовом сбое user.get
            // (тайм-аут/невалидный токен) карты inner_numbers/mobile_numbers
            // на следующем тике b24GetPhones обнулятся, и AMI-воркер
            // перестанет распознавать операторов до следующего успеха.
            // $res_data может остаться null, если первичный user.get не вернул
            // 'result' (тайм-аут/ошибка) — тогда foreach ниже дал бы E_WARNING.
            if (!is_array($res_data)) {
                $res_data = [];
            }
            $userCount = 0;
            foreach ($res_data as $page) {
                if (is_array($page)) {
                    $userCount += count($page);
                }
            }
            if ($userCount > 0 && !$batchFailed) {
                $this->saveCache(__FUNCTION__, $res_data, 90);
                $this->saveCache(__FUNCTION__."_LONG", $res_data, 7 * 24 * 3600);
            } else {
                // Пустой ИЛИ частичный ответ: не перетираем предыдущий снимок
                // неполными данными (иначе операторы из непрочитанных страниц
                // выпадут из inner_numbers — тот самый partial-dropout).
                // $batchError хранит ответ сбойного чанка; null == ответ пуст без
                // явной ошибки (все страницы вернули []).
                $this->logger->writeError(
                    'userGet: empty/partial result from user.get, keeping previous cache. response=' . json_encode($batchError ?? 'no_error_info')
                );
                // Возвращаем предыдущий снимок, чтобы вызывающий код
                // (b24GetPhones) не построил пустую карту inner_numbers.
                $fallback = $this->getCache(__FUNCTION__."_LONG");
                if (is_array($fallback) && !empty($fallback)) {
                    $res_data = $fallback;
                }
            }
        }elseif ($res_data === null ){
            $res_data = [];
        }

        if(!is_array($res_data)){
            $res_data = [];
        }

        if (count($res_data) > 1) {
            $res_data = array_merge(... $res_data);
        } elseif (count($res_data) === 1) {
            $res_data = $res_data[0]??[];
        }

        // Объединяем массивы данных в один и возвращаем результат.
        return ['result' => $res_data];
    }

    /**
     * Возвращает усеценный слева номер телефона.
     *
     * @param $number
     *
     * @return bool|string
     */
    public static function getPhoneIndex($number)
    {
        $number = preg_replace('/\D+/', '', $number);
        if(!is_numeric(str_replace('+', '', $number))){
            return $number;
        }
        return substr($number, -10);
    }

    /**
     * Интеграция с API телефонии.
     */

    /**
     * Синхронизация внешних линий.
     */
    public function syncExternalLines(): array
    {
        $external_lines_keys = [];
        $local_lines_keys    = [];
        $resp_data           = $this->getExternalLines();
        foreach ($resp_data as $line_data) {
            $external_lines_keys[] = $line_data['NUMBER'];
        }

        $arg = [];
        // Обход локальных данных внешних линий MIKOPX
        $db_data = ConnectorDb::invoke(ConnectorDb::FUNC_GET_EXTERNAL_LINES, []);
        foreach ($db_data as $line) {
            $local_lines_keys[] = $line['number'];
            if (in_array($line['number'], $external_lines_keys, true)) {
                continue;
            }
            // Номера нет в Б24, добавим его.
            $params                                = [
                'NUMBER' => $line['number'],
                'NAME'   => '' // $line['number']
            ];
            $arg[uniqid('externalLine.add', true)] = 'telephony.externalLine.add?' . http_build_query($params);
        }

        // Обход сохраненных в b24 внешних линий.
        foreach ($external_lines_keys as $line) {
            if (in_array($line, $local_lines_keys, true)) {
                continue;
            }
            $params = [
                'NUMBER' => $line,
                'NAME'   => '',
            ];
            // Ключа нет на MikoPBX. Удалим его из Б24
            $arg[uniqid('externalLine.add', true)] = 'telephony.externalLine.delete?' . http_build_query($params);
        }
        if (!empty($arg)) {
            $this->sendBatch($arg);
            usleep(500000);
        }

        return $db_data;
    }

    /**
     * @return array|mixed
     */
    protected function getExternalLines()
    {
        $key      = uniqid('externalLine.get', true);
        $arg      = [$key => 'telephony.externalLine.get'];
        $response = $this->sendBatch($arg);
        usleep(500000);

        return $response['result']['result'][$key] ?? [];
    }

    /**
     * Удаление всех внешних линий на портале.
     */
    public function deleteExternalLines(): void
    {
        $arg       = [];
        $resp_data = $this->getExternalLines();
        foreach ($resp_data as $line_data) {
            $params = [
                'NUMBER' => $line_data['NUMBER'],
            ];
            $arg[uniqid('externalLine.delete', true)] = 'telephony.externalLine.delete?' . http_build_query($params);
        }
        $this->sendBatch($arg);
    }

    /**
     * Получение информации правам доступа для приложения.
     *
     * @return PBXApiResult An object containing the result of the API call.
     */
    public function getScope(): PBXApiResult
    {
        $res            = new PBXApiResult();
        $res->processor = __METHOD__;
        $access_token   = $this->getAccessToken();
        if (empty($access_token)) {
            $res->messages[] = Util::translate('mod_b24_i_AuthError');

            return $res;
        }
        $res->success = true;
        $res_data     = $this->getCache(__FUNCTION__);
        if ($res_data === null || isset($res_data['error'])) {
            $params   = ["auth" => $access_token];
            $url      = "https://" . $this->portal . "/rest/scope";
            $res_data = $this->query($url, $params);
            $this->saveCache(__FUNCTION__, $res_data, 60);
        }

        if (is_array($res_data) && isset($res_data['error'])) {
            $res->messages = $res_data;
            $res->success  = false;
        } else {
            $res = $this->checkScope($res_data);
        }

        return $res;
    }

    /**
     * Скрыть карточку звонка для пользователя.
     *
     * @param string $tubeName
     *
     * @return array
     */
    public function getScopeAsync(string $tubeName=''): array
    {
        $params = [
            'auth'    => $this->getAccessToken(),
        ];
        $arg                   = [];
        $arg['scope'.'_'.uniqid('', true)."_$tubeName"] = 'scope?' . http_build_query($params);
        return $arg;
    }

    private function checkScope($res_data):PBXApiResult
    {
        $result  = $res_data['result'] ?? [];
        $res            = new PBXApiResult();
        $res->success   = true;
        $needles = [['user','user_basic'], 'telephony', 'crm'];
        foreach ($needles as $needle) {
            if(is_array($needle)){
                $found = false;
                foreach ($needle as $value){
                    if(in_array($value, $result, true)) {
                        $found = true;
                        break;
                    }
                }
                if($found !== false){
                    continue;
                }
            }elseif(in_array($needle, $result, true)) {
                continue;
            }
            $res->success    = false;
            $res->messages[] = Util::translate('mod_b24_i_CheckPermissions').' ' . implode(
                    ',',
                    $result
                );
            break;
        }
        return $res;
    }

    /**
     * Регистрация звонка на портале b24.
     *
     * @param array $options
     *
     * @return array
     */
    public function telephonyExternalCallRegister(array $options): array
    {
        // Сформируем кэш, чтобы исключить дублирующие события.
        $cache_key = "tmp180_call_register_{$options['USER_ID']}_" .
            strtotime($options['CALL_START_DATE']) . "_" .
            self::getPhoneIndex($options['PHONE_NUMBER']). "_" .
            self::getPhoneIndex($options['USER_PHONE_INNER']);

        $id = $options['linkedid']??'';
        $res_data = $this->getCache($cache_key);
        if ($res_data) {
            $this->mainLogger->writeInfo("Igonre $id 'telephonyExternalCallRegister' id dublicate...");
            return [[], ''];
        }
        // Сохраним кэш.
        $this->saveCache($cache_key, '1', 180);

        $show_card = '0';
        $userNumber = $this->b24Users[$options['USER_ID']]??'';
        if(empty($userNumber)){
            $userNumber = $options['USER_PHONE_INNER'];
        }
        $cardOpenSetting = $this->usersSettingsB24[$userNumber]['open_card_mode']??'';
        if ($cardOpenSetting === self::OPEN_CARD_DIRECTLY || $cardOpenSetting === '') {
            $show_card = '1';
        }
        $params = [
            'USER_PHONE_INNER' => '', // Внутренний номер пользователя
            'USER_ID'          => '', // Идентификатор пользователя
            'PHONE_NUMBER'     => '', // Номер телефона собеседника.
            'CALL_START_DATE'  => '', // Дата/время звонка в формате iso8601.
            'CRM_CREATE'       => '1',// Создавать или нет сущность CRMесли номер не найден
            'CRM_SOURCE'       => '', // STATUS_ID источника из справочника источников.
            'CRM_ENTITY_ID'    => '',
            'CRM_ENTITY_TYPE'  => '',
            'SHOW'             => $show_card,// [0/1] Показывать ли карточку звонка?
            'TYPE'             => '1', // 1 - исходящий 2 - входящий 3 - входящий с перенаправлением  4 - обратный
            'LINE_NUMBER'      => '',  // Номер внешней линии, через который совершался звонок
            'CALL_LIST_ID'     => '',  // Идентификатор списка обзвона, к которому должен быть привязан звонок.
            'auth'             => $this->getAccessToken(),
        ];

        $this->fillPropertyValues($options, $params);

        $arg       = [];
        $key       = self::API_CALL_REGISTER.'_'.$id . uniqid('', true);
        $arg[$key] = self::API_CALL_REGISTER.'?' . http_build_query($params);

        $options['time']       = time();
        $this->mem_cache[$key] = $options;

        return [$arg, $key];
    }

    /**
     * Запись в базу данных идентификаторов звонка.
     *
     * @param $key
     * @param $response
     */
    public function telephonyExternalCallPostRegister($key, $response): array
    {
        $request = $this->mem_cache[$key] ?? null;
        if ( ! $request) {
            return [];
        }
        unset($this->mem_cache[$key]);
        ConnectorDb::invoke(ConnectorDb::FUNC_UPDATE_CDR_BY_UID, [$request['UNIQUEID'], $request, $response]);

        return [$request['linkedid'], $response['CALL_ID']];
    }

    /**
     * @param       $options
     * @param array $params
     */
    protected function fillPropertyValues($options, array &$params): void
    {
        foreach ($options as $key => $value) {
            if (array_key_exists($key, $params)) {
                $params[$key] = $value;
            }
        }
        $del_keys = [];
        foreach ($params as $key => $value) {
            if ($value === '') {
                $del_keys[] = $key;
            }
        }
        foreach ($del_keys as $key) {
            // Не будем отправлять пустые данные.
            unset($params[$key]);
        }
    }

    /**
     * Готовит CALL_ID для batch-параметра. Если значение — ключ register-метода
     * (register ещё не выполнился, реального CALL_ID нет), оборачивает его в
     * $result[<key>][CALL_ID], чтобы Bitrix24 разрешил ссылку на результат
     * предыдущего вызова в этой же транзакции. Уже разрешённые/реальные значения
     * (externalCall.xxx или $result[...]) возвращаются без изменений.
     *
     * @param string $callId
     * @return string
     */
    public function resolveBatchCallId(string $callId): string
    {
        if ($callId === '') {
            return $callId;
        }
        if (stripos($callId, '$result[') === 0) {
            return $callId;
        }
        if (stripos($callId, self::API_CALL_REGISTER) === 0) {
            return '$result['.$callId.'][CALL_ID]';
        }
        return $callId;
    }

    /**
     * Регистрация факта завершения звонка в b24.
     * @param $options
     * @param $tmpCallsData
     *
     * @return array
     */
    public function telephonyExternalCallFinish($options, &$tmpCallsData): array
    {
        $arg     = [];
        $callId = '';
        $callDataFromDB = [];
        $finishKey = '';

        $result = ConnectorDb::invoke(ConnectorDb::FUNC_GET_CDR_BY_LINKED_ID, [$options]);
        if(!empty($result)){
            [$callDataFromDB, $callId] = $result;
        }
        $id = $options['linkedid'];
        if (empty($callId)) {
            $callId = $tmpCallsData[$id]['CALL_ID'] ?? '';
        }
        if (empty($callId)) {
            $this->mainLogger->writeInfo($options, "CALL_ID is empty, ConnectorDb and tmpCallsData have no data ($id)");
            return [$arg,$finishKey];
        }

        // 1) Дедуп ПЛЕЧА (UNIQUEID): блокирует повтор того же AMI-эвента (один и тот же leg).
        $legDedupKey = self::API_CALL_FINISH.'_leg_'.$options['UNIQUEID'];
        if($this->getCache($legDedupKey)){
            if ($options['export_records'] && !empty($options['FILE'])) {
                $this->mainLogger->writeInfo($options, "Duplicate finish for leg, attaching record ($callId).");
                $this->telephonyExternalCallAttachRecord($options['FILE'], $callId, $arg);
            } else {
                $this->mainLogger->writeInfo($options, "Duplicate finish for leg, ignored ($callId).");
            }
            return [$arg,$finishKey];
        }
        $this->saveCache($legDedupKey, true, 30);

        // 2) Учитываем плечо в "best leg" (по DURATION). Best leg используется в
        // PostFinish для назначения ASSIGNED_BY_ID лида/контакта/сделки реальному
        // собеседнику, а не первому ответившему до перевода.
        $duration = isset($options['DURATION']) ? (int)$options['DURATION'] : 0;
        $userId   = isset($options['USER_ID'])  ? (string)$options['USER_ID']  : '';
        $this->updateBestLegForCall($id, $userId, $duration);

        ///////////////////////////////////////////////////////////////
        // 3) Подмена $callId через ARGS_REGISTER_<UNIQUEID> ДО дедупа finishOneKey.
        // Для второго (и далее) плеча HTTP-воркер уже отправил отдельный
        // telephony.externalcall.register (см. WorkerBitrix24IntegrationHTTP.php:609
        // ветка transfer: $tmpCallsData[...]['ARGS_REGISTER_'.$UNIQUEID]) — на каждое
        // плечо B24 возвращает СВОЙ CALL_ID. Без подмены ниже finishOneKey-дедуп
        // сравнивает оригинальный CALL_ID (первого плеча) и схлопывает все
        // последующие плечи в attachRecord (Bitrix24 хранит один файл на CALL_ID,
        // и записи плеч до перевода теряются, а в карточке звонка USER_ID остаётся
        // от первого ответившего). С per-leg CALL_ID в B24 на один MikoPBX-звонок
        // создаётся отдельная карточка звонка на каждое плечо: свой USER_ID, своя
        // запись, свой DURATION. Регрессия c0de8d3 (24.02.2026) отменена.
        $callData = &$tmpCallsData[$id];
        $regData  = $tmpCallsData[$id]['ARGS_REGISTER_'.$options['UNIQUEID']]??[];
        // Запись всегда загружается фоново: webm дописывается ядром уже после
        // hangup, и в момент finish файла на диске может не быть — его дождётся
        // UploaderB24. Поэтому достаточно непустого пути к записи.
        $fileReady = !empty($options['FILE']);
        // Проверяем, что register не отдедупился: при повторе он возвращает [[],''] —
        // если подставить $key='' в "$result[][CALL_ID]", получится невалидная
        // batch-ссылка, и B24 отвергнет finish с "Call is not found". В таком случае
        // оставляем оригинальный $callId и проваливаемся в обычный дедуп-attachRecord
        // (поведение fallback, как до возврата per-leg).
        $hasFreshRegister = !empty($regData[1] ?? '');
        if( $fileReady &&
            isset($callData['MAIN_FILE']) && !isset($callData['FILE_'.$options['UNIQUEID']] ) &&
            $hasFreshRegister) {
            // Подключаем register этого плеча к нашему batch и берём из него CALL_ID.
            [$arg, $key] = $regData;
            $callId = '$result['.$key.'][CALL_ID]';
            $callData['FILE_'.$options['UNIQUEID']] = $options['FILE'];
        }
        if(!isset($callData['MAIN_FILE'])){
            $callData['MAIN_FILE'] = $options['FILE'];
        }

        // 4) Дедуп ЗВОНКА по подменённому CALL_ID. Для первого плеча — оригинальный
        // CALL_ID; для второго — новый (из ARGS_REGISTER), значит в кеше его нет,
        // и finish пройдёт в B24 как самостоятельный звонок.
        $finishOneKey = self::API_CALL_FINISH.'_'.$callId;
        if($this->getCache($finishOneKey)){
            if ($options['export_records'] && !empty($options['FILE'])) {
                $this->mainLogger->writeInfo($options, "Finish already sent, attaching record ($callId).");
                $this->telephonyExternalCallAttachRecord($options['FILE'], $callId, $arg);
            } else {
                $this->mainLogger->writeInfo($options, "The challenge has already been finish earlier ($callId).");
            }
            return [$arg,$finishKey];
        }
        $this->saveCache($finishOneKey, true, 30);
        ///////////////////////////////////////////////////////////////
        $userId = (intval($callDataFromDB['answer']??0) === 1) ? $callDataFromDB['user_id']??'' : '';
        // Если register уйдёт в одном batch — finish должен ссылаться на его результат.
        $callId = $this->resolveBatchCallId((string)$callId);
        $params = [
            'CALL_ID'       => $callId,
            'USER_ID'       => $userId,
            'DURATION'      => '',
            'COST'          => '', // Стоимость звонка.
            'COST_CURRENCY' => '', // Валюта, в которой указана стоимость звонка.
            'STATUS_CODE'   => '', // SIP-код статуса звонка.
            'FAILED_REASON' => '', // Причина несостоявшегося звонка.
            'VOTE'          => '', // Оценка звонка пользователем (если АТС поддерживает функционал оценки разговора).
            'ADD_TO_CHAT'   => 0,
            'auth'          => $this->getAccessToken(),
        ];
        $this->fillPropertyValues($options, $params);

        $finishKey       = self::API_CALL_FINISH.'_'.$id.'_' . uniqid('', true);
        $arg[$finishKey] = self::API_CALL_FINISH.'?' . http_build_query($params);
        // linkedid плеча для PostFinish (понадобится для вычитки best leg из кеша).
        $this->mem_cache["$finishKey-leg"] = [
            'linkedid' => $id,
        ];
        if ($options['export_records']) {
            $this->telephonyExternalCallAttachRecord($options['FILE'], $callId, $arg);
        }

        if ($options['GLOBAL_STATUS'] === 'ANSWERED' && $options['disposition'] !== 'ANSWERED') {
            $this->mem_cache[$finishKey] = $callDataFromDB;
        }
        if ($options['GLOBAL_STATUS'] !== 'ANSWERED') {
            $this->mem_cache["$finishKey-missed"]   = $callDataFromDB;
        }
        if ($options['GLOBAL_STATUS'] === 'ANSWERED' && $options['disposition'] === 'ANSWERED') {
            $this->mem_cache["$finishKey-answered"] = $callDataFromDB;
        }
        $this->mainLogger->writeInfo($params, "Add finish req ($id)");
        return [$arg,$finishKey];
    }

    /**
     * Сохраняет плечо с максимальной длительностью для звонка (linkedid).
     * Используется в PostFinish, чтобы ASSIGNED_BY_ID назначался по реальному
     * собеседнику, завершившему разговор, а не по первому ответившему до перевода.
     */
    private function updateBestLegForCall(string $linkedId, string $userId, int $duration): void
    {
        if ($linkedId === '' || $userId === '') {
            return;
        }
        $key  = self::API_CALL_FINISH.'-best-leg-'.$linkedId;
        $best = $this->getCache($key);
        if (!is_array($best) || $duration > (int)($best['duration'] ?? -1)) {
            $this->saveCache($key, ['user_id' => $userId, 'duration' => $duration], 300);
        }
    }

    /**
     * Возвращает USER_ID плеча с максимальной длительностью для звонка.
     */
    private function getBestLegUserId(string $linkedId): string
    {
        if ($linkedId === '') {
            return '';
        }
        $best = $this->getCache(self::API_CALL_FINISH.'-best-leg-'.$linkedId);
        return is_array($best) ? (string)($best['user_id'] ?? '') : '';
    }

    /**
     * Обработка действий после получения ответа на telephonyExternalCallFinish.
     * @param string $finishKey
     * @param array  $response
     * @param array  $queryArray
     */
    public function telephonyExternalCallPostFinish(string $finishKey, array $response, array &$queryArray): void{
        $cache_data = $this->getMemCache($finishKey);
        $activityId = $response['CRM_ACTIVITY_ID']??'';
        $activityWillBeDeleted = (bool)$cache_data && !empty($activityId);
        if($activityWillBeDeleted){
            // Постановка задачи на удаление activity.
            $queryArray[] = $this->crmActivityDelete($activityId);
        }
        $cacheData = $this->getMemCache("$finishKey-answered");
        if($cacheData === null){
            $cacheData = $this->getMemCache("$finishKey-missed");
        }
        $id = str_replace(self::API_CALL_FINISH, '', $finishKey);

        // Описание дела звонка (linkedid, плечо, длительность) обновляем только
        // если B24 вернул CRM_ACTIVITY_ID. Раньше запрос уходил в одном batch с
        // finish по ссылке на ещё пустой ID, и B24 отвечал ошибкой на каждом звонке.
        // Для удаляемого дела описание не пишем.
        $activityDescription = $this->getMemCache("$finishKey-desc");
        if (!empty($activityId) && !$activityWillBeDeleted
            && is_string($activityDescription) && $activityDescription !== '') {
            $queryArray[] = $this->crmActivityUpdate($activityId, $id, $activityDescription);
        }

        // ASSIGNED_BY_ID назначаем по "лучшему" плечу (с максимальной DURATION) звонка,
        // если оно известно. Это важно при переводе: B24 принимает только первый finish
        // (на CALL_ID), и его USER_ID может оказаться не тем, кто реально завершил
        // разговор. Подменяем PORTAL_USER_ID лучшим из всех собранных плеч.
        $legMeta      = $this->getMemCache("$finishKey-leg");
        $linkedId     = is_array($legMeta) ? (string)($legMeta['linkedid'] ?? '') : '';
        $bestUserId   = $this->getBestLegUserId($linkedId);
        $portalUserId = (string)($response['PORTAL_USER_ID'] ?? '');
        $assignTo     = ($bestUserId !== '') ? $bestUserId : $portalUserId;

        if(isset($cacheData['contact_id'])){
            $queryArray[] = $this->crmContactUpdate($cacheData['contact_id'], $assignTo, $id);
        }
        if(isset($cacheData['deal_id'])){
            $queryArray[] = $this->crmDealUpdate($cacheData['deal_id'], $assignTo, $id);
        }
        if(isset($cacheData['lead_id'])){
            $queryArray[] = $this->crmLeadUpdate($cacheData['lead_id'], $assignTo, $id);
        }
    }

    /**
     * Обновление пользователя для Lead,
     * @param string $id
     * @param string $newUserId
     * @param string $linkedId
     * @return array
     */
    public function crmDealUpdate(string $id, string $newUserId, string $linkedId = ''): array
    {
        $params = [
            'id'   => $id,
            'fields' => [
                'ASSIGNED_BY_ID' => $newUserId
            ],
            'auth' => $this->getAccessToken(),
            'params' => [
                'REGISTER_SONET_EVENT' => 'N'
            ]
        ];
        $arg = [];
        $arg['crm.deal.update_'.$linkedId.'_' . uniqid('', true)] = 'crm.deal.update?' . http_build_query($params);
        return $arg;
    }

    /**
     * Обновление пользователя для Lead,
     * @param string $phone
     * @param string $id
     * @param string $user
     * @param string $did
     * @return array
     */
    public function crmAddLead(string $phone, string $id = '', string  $user = '', string $did = ''): array
    {
        $params = [
            'fields' => [
                'TITLE' => "$phone - Входящий звонок | $did",
                'OPENED' => "Y",
                "STATUS_ID" => "NEW",
                "ASSIGNED_BY_ID" => $user,
                "PHONE"=> [ [ "VALUE"=> $phone, "VALUE_TYPE"=> "WORK" ] ]
            ],
            'auth' => $this->getAccessToken(),
            'params' => [
                'REGISTER_SONET_EVENT' => 'N'
            ]
        ];
        $arg = [];
        if(empty($id)){
            $id = self::API_CRM_ADD_LEAD.'_' . uniqid('', true);
        }else{
            $id = self::API_CRM_ADD_LEAD.'_' . $id;
        }
        $arg[$id] = self::API_CRM_ADD_LEAD.'?' . http_build_query($params);
        return $arg;
    }

    /**
     * Запрос синхронизации справочников.
     * @param string $type
     * @param array $arIds
     * @return array
     */
    public function crmListEnt(string $type, array $arIds = []): array
    {
        $id = '0';
        $select = [ "ID", "ASSIGNED_BY_ID", "PHONE"];
        if(self::API_CRM_LIST_CONTACT === $type){
            $id = $this->lastContactId;
            $select = [ "ID", "NAME", "LAST_NAME", "SECOND_NAME", "COMPANY_ID",  "ASSIGNED_BY_ID", "PHONE", "LEAD_ID", "DATE_CREATE", "DATE_MODIFY"];
        }elseif (self::API_CRM_LIST_COMPANY === $type){
            $id = $this->lastCompanyId;
            $select = [ "ID", "TITLE",  "ASSIGNED_BY_ID", "PHONE", "LEAD_ID", "DATE_CREATE", "DATE_MODIFY"];
        }elseif (self::API_CRM_LIST_LEAD === $type){
            $id = $this->lastLeadId;
            $select = [ "ID", "TITLE",  "ASSIGNED_BY_ID", "PHONE", "CONTACT_ID", "COMPANY_ID", "STATUS_ID", "STATUS_SEMANTIC_ID", "DATE_CREATE", "DATE_MODIFY"];
        }
        if(empty($arIds)){
            $filter = ['>ID' => $id];
            $keyId = $type . '_init';
        }else{
            $filter = ['ID' => $arIds];
            $keyId = $type . '_update_'.uniqid('', true);
        }
        $type = strtolower($type);
        $params = [
            'order'  => ["ID" =>  "ASC"],
            'filter' => $filter,
            'start'  => '-1',
            'select' => $select,
            'auth'   => $this->getAccessToken(),
        ];
        $arg = [];
        $arg[$keyId] = $type.'?' . http_build_query($params);
        return $arg;
    }

    /**
     * Уровень 3.2: команда проверки существования объектов CRM по списку ID.
     * Едет довеском в sync-батч (без нового round-trip). В ответе возвращаются
     * только существующие ID — отсутствующие считаются удалёнными и вычищаются
     * из m_B24PhoneBook (см. applyCacheVerifyResults). Ключ `b24verify_<short>`
     * специально не совпадает с `<method>_init/_update`, чтобы не попасть в
     * crmListEntResults и не сдвинуть ID-курсор.
     *
     * @param string $method    crm.lead.list|crm.contact.list|crm.company.list
     * @param string $shortType LEAD|CONTACT|COMPANY
     * @param array  $ids       идентификаторы для проверки
     * @return array
     */
    public function crmVerifyExistence(string $method, string $shortType, array $ids): array
    {
        $params = [
            'order'  => ['ID' => 'ASC'],
            'filter' => ['ID' => array_values($ids)],
            'select' => ['ID'],
            'start'  => '-1',
            'auth'   => $this->getAccessToken(),
        ];
        return ['b24verify_' . $shortType => strtolower($method) . '?' . http_build_query($params)];
    }

    /**
     * Сохранение данных контактов.
     * @param $action
     * @param $keyId
     * @param $data
     * @param bool $waitSave
     * @return void
     */
    public function crmListEntResults($action, $keyId, $data, bool $waitSave = true):void
    {
        if(empty($data)){
            return;
        }
        $chunks = array_chunk($data, 3);
        foreach ($chunks as $chunk) {
            $settings = ConnectorDb::invoke(ConnectorDb::FUNC_UPDATE_ENT_CONTACT, [$action, $chunk], $waitSave);
            usleep(100000);
        }
        if($waitSave === false || $keyId === 'update' || empty($settings)){
            return;
        }
        $settings = (object)$settings;
        $this->lastContactId = empty($settings->lastContactId)?"0":$settings->lastContactId;
        $this->lastCompanyId = empty($settings->lastCompanyId)?"0":$settings->lastCompanyId;
        $this->lastLeadId    = empty($settings->lastLeadId)?"0":$settings->lastLeadId;
    }

    /**
     * Обновление пользователя для Lead,
     * @param string $id
     * @param string $newUserId
     * @param string $linkedId
     * @return array
     */
    public function crmContactUpdate(string $id, string $newUserId, string $linkedId = ''): array
    {
        $params = [
            'id'   => $id,
            'fields' => [
                'ASSIGNED_BY_ID' => $newUserId,
            ],
            'auth' => $this->getAccessToken(),
            'params' => [
                'REGISTER_SONET_EVENT' => 'N'
            ]
        ];
        $arg = [];
        $arg['crm.contact.update_'.$linkedId . '_' . uniqid('', true)] = 'crm.contact.update?' . http_build_query($params);
        return $arg;
    }

    /**
     * Обновление пользователя для Lead,
     * @param string $id
     * @param string $newUserId
     * @param string $linkedId
     * @return array
     */
    public function crmLeadUpdate(string $id, string $newUserId, string $linkedId = ''): array
    {
        $params = [
            'id'   => $id,
            'fields' => [
                'ASSIGNED_BY_ID' => $newUserId
            ],
            'auth' => $this->getAccessToken(),
            'params' => [
                'REGISTER_SONET_EVENT' => 'N'
            ]
        ];

        $arg                                        = [];
        $arg['crm.lead.update_'.$linkedId.'_'. uniqid('', true)] = 'crm.lead.update?' . http_build_query($params);

        return $arg;
    }

    /**
     * Обновление дела звонка,
     * @param string $id
     * @param string $linkedId
     * @param string $description
     * @return array
     */
    public function crmActivityUpdate(string $id, string $linkedId, string $description): array
    {
        $params = [
            'id'   => $id,
            'fields' => [
                'DESCRIPTION' => $description
            ],
            'auth' => $this->getAccessToken(),
        ];
        $arg = [];
        $arg['crm.activity.update_'.$linkedId.'_'. uniqid('', true)] = 'crm.activity.update?' . http_build_query($params);
        return $arg;
    }

    /**
     * Обработка ответа запроса загрузки файла.
     * @param $key
     * @param $uploadUrl
     * @return array
     */
    public function telephonyPostAttachRecord($key, $uploadUrl): array
    {
        $data = $this->getMemCache($key);
        if(empty($uploadUrl) || empty($data)){
            return [];
        }
        $data['uploadUrl'] = $uploadUrl;
        return $data;
    }

    /**
     * Прикрепление записи разговора к звонку в b24.
     *
     * Запись всегда загружается фоново (UploaderB24): webm дописывается ядром уже
     * после hangup, и в момент finish файла на диске может не быть. Поэтому здесь
     * проверка file_exists не делается — здесь только запрашивается uploadUrl и
     * ставится задача загрузчику. Раньше был и синхронный режим (файл читался и
     * отправлялся в этом же batch): на прошивках с webm он отдавал Bitrix24 сырой
     * webm под именем .mp3.
     *
     * @param $filename
     * @param $callId
     * @param $arg
     * @return void
     */
    private function telephonyExternalCallAttachRecord($filename, $callId, &$arg): void
    {
        if (empty($filename)) {
            return;
        }
        $FILENAME     = basename($filename);
        $ext = strtolower(pathinfo($FILENAME, PATHINFO_EXTENSION));
        $targetFormat = '';
        if (!in_array($ext, ['mp3', 'wav'], true)) {
            // Bitrix24 принимает только mp3 и wav. Расширение должно совпадать с тем,
            // что реально отправит загрузчик, поэтому формат выбирается уже здесь.
            $targetFormat = $this->getRecordUploadFormat();
            if ($targetFormat === '') {
                return;
            }
            $FILENAME = pathinfo($FILENAME, PATHINFO_FILENAME) . '.' . $targetFormat;
        }
        $callId = $this->resolveBatchCallId((string)$callId);
        $params = [
            'CALL_ID'      => $callId,
            'FILENAME'     => $FILENAME,
            'auth'         => $this->getAccessToken(),
        ];
        $cmd = self::API_ATTACH_RECORD.'?'.http_build_query($params);
        $key = self::API_ATTACH_RECORD.'_'.uniqid('', true);
        $arg[$key] = $cmd;
        $this->mem_cache[$key] = [
            'CALL_ID'      => $callId,
            'FILENAME'     => $filename,
            'FORMAT'       => $targetFormat,
        ];
    }

    /**
     * Скрыть карточку звонка для пользователя.
     *
     * @param $options
     *
     * @return array
     */
    public function telephonyExternalCallHide($options): array
    {
        $params = [
            'CALL_ID' => '',
            'USER_ID' => '',
            'auth'    => $this->getAccessToken(),
        ];
        $this->fillPropertyValues($options, $params);
        $params['CALL_ID'] = $this->resolveBatchCallId((string)$params['CALL_ID']);

        $arg                   = [];
        $arg[self::API_CALL_HIDE.'_'.$options['linkedid'].'_'.uniqid('', true)] = self::API_CALL_HIDE.'?' . http_build_query($params);

        return $arg;
    }

    /**
     * Показать карточку звонка для пользователя.
     *
     * @param $options
     *
     * @return array
     */
    public function telephonyExternalCallShow($options): array
    {
        $params = [
            'CALL_ID' => '',
            'USER_ID' => '',
            'auth'    => $this->getAccessToken(),
        ];
        $this->fillPropertyValues($options, $params);
        $params['CALL_ID'] = $this->resolveBatchCallId((string)$params['CALL_ID']);

        $arg                   = [];
        $arg[self::API_CALL_SHOW.$options['linkedid'].'_'.uniqid('', true)] = self::API_CALL_SHOW.'?' . http_build_query($params);

        return $arg;
    }

    /**
     * Удаление Дела по ID
     *
     * @param      $id
     *
     * @return array
     */
    public function crmActivityDelete($id): array
    {
        $params = [
            'ID'   => $id,
            'auth' => $this->getAccessToken(),
        ];

        $arg                                        = [];
        $arg['activity.delete_' . uniqid('', true)] = 'crm.activity.delete?' . http_build_query($params);

        return $arg;
    }

    /**
     */
    public function startAllServices(): void
    {
        // Сервисы будут запущены по cron в течение минуты.
    }

    public function testUpdateToken($token):void
    {
        $this->updateToken($token);
    }
}
