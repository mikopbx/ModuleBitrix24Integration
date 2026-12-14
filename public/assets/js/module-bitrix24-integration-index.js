"use strict";

/*
 * Copyright © MIKO LLC - All Rights Reserved
 * Unauthorized copying of this file, via any medium is strictly prohibited
 * Proprietary and confidential
 * Written by Alexey Portnov, 5 2020
 */

/* global globalRootUrl, globalTranslate, Form, SemanticLocalization, InputMaskPatterns  */
var ModuleBitrix24Integration = {
  $formObj: $('#module-bitrix24-integration-form'),
  $submitButton: $('#submitbutton'),
  $statusToggle: $('#module-status-toggle'),
  $moduleStatus: $('#status'),
  $dirrtyField: $('#dirrty'),
  $usersCheckBoxes: $('#extensions-table .checkbox'),
  $globalSearch: $('#globalsearch'),
  $recordsTable: $('#external-line-table'),
  $addNewButton: $('#add-new-external-line-button'),
  $syncLinksButton: $('#sync-links-button'),
  $syncLinksStatus: $('#sync-links-status'),
  linksSyncPollHandle: null,
  $rebuildCacheButton: $('#rebuild-cache-button'),
  $rebuildCacheStatus: $('#rebuild-cache-status'),
  $elRegion: $('#b24_region'),
  $elAppData: $('#b24-app-data'),
  inputNumberJQTPL: 'input.external-number',
  $maskList: null,
  getNewRecordsAJAXUrl: "".concat(globalRootUrl, "module-bitrix24-integration/getExternalLines"),
  validateRules: {
    portal: {
      identifier: 'portal',
      rules: [{
        type: 'empty',
        prompt: globalTranslate.mod_b24_i_ValidatePortalEmpty
      }]
    },
    client_id: {
      identifier: 'client_id',
      depends: 'isREST',
      rules: [{
        type: 'empty',
        prompt: globalTranslate.mod_b24_i_ValidateClientIDEmpty
      }]
    },
    client_secret: {
      identifier: 'client_secret',
      depends: 'isREST',
      rules: [{
        type: 'empty',
        prompt: globalTranslate.mod_b24_i_ValidateClientSecretEmpty
      }]
    }
  },
  onChangeRegion: function onChangeRegion() {
    var region = ModuleBitrix24Integration.$elRegion.val();

    if (region === 'REST_API') {
      ModuleBitrix24Integration.$formObj.form('set value', 'isREST', true);
      ModuleBitrix24Integration.$elAppData.show();
    } else {
      ModuleBitrix24Integration.$formObj.form('set value', 'isREST', '');
      ModuleBitrix24Integration.$elAppData.hide();
    }

    ModuleBitrix24Integration.onChangeField();
  },
  updateAuthInfo: function updateAuthInfo(e) {
    var data = e.originalEvent.data;

    if (typeof data !== 'string' && data.code !== undefined) {
      data.region = ModuleBitrix24Integration.$elRegion.val();
      data.portal = $('#portal').val();
      $.post("".concat(globalRootUrl, "module-bitrix24-integration/activateCode"), data, function (result) {
        console.log(result);
      });
      ModuleBitrix24Integration.popup.close();
    }
  },
  onChangeField: function onChangeField() {
    if ($('#create-lead').checkbox('is checked')) {
      $('#lead-type').show();
    } else {
      $('#lead-type').hide();
    }
  },
  initialize: function initialize() {
    var _this = this;

    ModuleBitrix24Integration.checkStatusToggle();
    window.addEventListener('ModuleStatusChanged', ModuleBitrix24Integration.checkStatusToggle);
    ModuleBitrix24Integration.initializeForm(); // Необязательные поля: в Fomantic пункт с пустым value — это placeholder,
    // выбрать его нельзя, поэтому без clearable выбранное значение
    // не сбросить обратно в «не задано».

    var optionalSelects = 'select[name="responsibleMissedCalls"], select[name="callbackQueue"]';
    $('.dropdown').not(optionalSelects).dropdown();
    $(optionalSelects).dropdown({
      clearable: true
    });
    ModuleBitrix24Integration.onChangeRegion();
    ModuleBitrix24Integration.onChangeField();
    ModuleBitrix24Integration.$elRegion.change(ModuleBitrix24Integration.onChangeRegion);
    $('.avatar').each(function () {
      if ($(_this).attr('src') === '') {
        $(_this).attr('src', "".concat(globalRootUrl, "assets/img/unknownPerson.jpg"));
      }
    });
    $('#extensions-menu .item').tab();
    $('#extensions-table').DataTable({
      lengthChange: false,
      paging: false,
      info: false,
      columns: [{
        orderable: false,
        searchable: false
      }, null, null, null, null],

      /**
       * Draw event - fired once the table has completed a draw.
       */
      drawCallback: function drawCallback() {
        $('#extensions-table .select-group').each(function (index, obj) {
          $(obj).dropdown({
            values: ModuleBitrix24Integration.makeDropdownList($(obj).attr('data-value'))
          });
        });
        $('#extensions-table .select-group').dropdown({
          onChange: ModuleBitrix24Integration.changeCardModeInList
        });
        $('#extensions-table div.text').each(function (index, obj) {
          $(obj).text(globalTranslate['mod_b24_i_OPEN_CARD_' + $(obj).parent().attr('data-value')]);
        });
      },
      order: [1, 'asc'],
      language: SemanticLocalization.dataTableLocalisation
    });
    $(window).bind('message', ModuleBitrix24Integration.updateAuthInfo);
    $("#login-button").on('click', function (e) {
      var portal = $('#portal').val();
      $.post("".concat(Config.pbxUrl, "/admin-cabinet/module-bitrix24-integration/getAppId"), {
        'region': $('#b24_region').val()
      }, function (data) {
        var url = "https://".concat(portal, "/oauth/authorize/?client_id=").concat(data.client_id, "&");
        ModuleBitrix24Integration.popup = window.open(url, 'Auth', 'scrollbars, status, resizable, width=750, height=580');
      });
    });
    $('#create-lead').checkbox({
      onChange: function onChange() {
        ModuleBitrix24Integration.onChangeField();
      }
    });
    ModuleBitrix24Integration.$usersCheckBoxes.checkbox({
      onChange: function onChange() {
        ModuleBitrix24Integration.$dirrtyField.val(Math.random());
        ModuleBitrix24Integration.$dirrtyField.trigger('change');
        ModuleBitrix24Integration.onChangeField();
      }
    });
    ModuleBitrix24Integration.$usersCheckBoxes.checkbox('attach events', '.check.button', 'check');
    ModuleBitrix24Integration.$usersCheckBoxes.checkbox('attach events', '.uncheck.button', 'uncheck');
    ModuleBitrix24Integration.$globalSearch.on('keyup', function (e) {
      if (e.keyCode === 13 || e.keyCode === 8 || ModuleBitrix24Integration.$globalSearch.val().length === 0) {
        var text = "".concat(ModuleBitrix24Integration.$globalSearch.val());
        ModuleBitrix24Integration.applyFilter(text);
      }
    });
    ModuleBitrix24Integration.$recordsTable.dataTable({
      serverSide: true,
      processing: true,
      ajax: {
        url: ModuleBitrix24Integration.getNewRecordsAJAXUrl,
        type: 'POST',
        dataSrc: 'data'
      },
      columns: [{
        data: null
      }, {
        data: 'name'
      }, {
        data: 'number'
      }, {
        data: 'alias'
      }, {
        data: null
      }],
      paging: false,
      // scrollY: $(window).height() - ModuleBitrix24Integration.$recordsTable.offset().top-200,
      // stateSave: true,
      sDom: 'rtip',
      deferRender: true,
      bAutoWidth: false,
      info: false,
      // scrollCollapse: true,
      // scroller: true,

      /**
       * Конструктор строки записи
       * @param row
       * @param data
       */
      createdRow: function createdRow(row, data) {
        var templateDisable = '<div class="ui fitted toggle checkbox">\n' + '                <input type="checkbox" ' + ('' + data.disabled === '0' ? 'checked=""' : '') + ' tabindex="0" class="hidden"> <label></label>\n' + '                </div>';
        var templateName = '<div class="ui transparent fluid input inline-edit">' + "<input class=\"external-name\" type=\"text\" data-value=\"".concat(data.name, "\" value=\"").concat(data.name, "\">") + '</div>';
        var templateNumber = '<div class="ui transparent fluid input inline-edit">' + "<input class=\"external-number\" type=\"text\" data-value=\"".concat(data.number, "\" value=\"").concat(data.number, "\">") + '</div>';
        var templateDid = '<div class="ui transparent input inline-edit">' + "<input class=\"external-aliases\" type=\"text\" data-value=\"".concat(data.alias, "\" value=\"").concat(data.alias, "\">") + '</div>';
        var templateDeleteButton = '<div class="ui small basic icon buttons action-buttons">' + "<a href=\"#\" data-value = \"".concat(data.id, "\"") + " class=\"ui button delete two-steps-delete popuped\" data-content=\"".concat(globalTranslate.bt_ToolTipDelete, "\">") + '<i class="icon trash red"></i></a></div>';
        $('td', row).eq(0).html(templateDisable);
        $('td', row).eq(1).html(templateName);
        $('td', row).eq(2).html(templateNumber);
        $('td', row).eq(3).html(templateDid);
        $('td', row).eq(4).html(templateDeleteButton);
      },

      /**
       * Draw event - fired once the table has completed a draw.
       */
      drawCallback: function drawCallback() {
        ModuleBitrix24Integration.initializeInputmask($(ModuleBitrix24Integration.inputNumberJQTPL));
        ModuleBitrix24Integration.$recordsTable.find('div.checkbox').checkbox({
          onChange: function onChange() {
            Form.$formObj.form('set value', 'dirrty', Math.random());
            Form.checkValues();
          }
        });
      },
      language: SemanticLocalization.dataTableLocalisation,
      ordering: false
    });
    ModuleBitrix24Integration.dataTable = ModuleBitrix24Integration.$recordsTable.DataTable(); // Двойной клик на поле ввода номера

    $('body').on('focusin', '.external-name, .external-number, .external-aliases ', function (e) {
      $(e.target).transition('glow');
      $(e.target).closest('div').removeClass('transparent').addClass('changed-field');
      $(e.target).attr('readonly', false);
      ModuleBitrix24Integration.$dirrtyField.val(Math.random());
      ModuleBitrix24Integration.$dirrtyField.trigger('change');
      Form.$formObj.form('set value', 'dirrty', Math.random());
      Form.checkValues();
    }); // Отправка формы на сервер по уходу с поля ввода

    $('body').on('focusout', '.external-name, .external-number, .external-aliases', function (e) {
      $(e.target).closest('div').addClass('transparent').removeClass('changed-field');
      $(e.target).attr('readonly', true);
      ModuleBitrix24Integration.$dirrtyField.val(Math.random());
      ModuleBitrix24Integration.$dirrtyField.trigger('change');
      Form.$formObj.form('set value', 'dirrty', Math.random());
      Form.checkValues();
    }); // Клик на кнопку удалить

    $('body').on('click', 'a.delete', function (e) {
      e.preventDefault();
      $(e.target).closest('tr').remove();

      if (ModuleBitrix24Integration.$recordsTable.find('tbody > tr').length === 0) {
        ModuleBitrix24Integration.$recordsTable.find('tbody').append('<tr class="odd"></tr>');
      }

      Form.$formObj.form('set value', 'dirrty', Math.random());
      Form.checkValues();
    }); // Добавление новой строки

    ModuleBitrix24Integration.$addNewButton.on('click', function (e) {
      e.preventDefault();
      $('.dataTables_empty').remove();
      var id = "new".concat(Math.floor(Math.random() * Math.floor(500)));
      var rowTemplate = "<tr id=\"".concat(id, "\" class=\"ext-line-row\">") + '<td><div class="ui fitted toggle checkbox"><input type="checkbox" checked="" tabindex="0" class="hidden"> <label></label></div></td>' + '<td><div class="ui fluid input inline-edit changed-field"><input class="external-name" type="text" data-value="" value=""></div></td>' + '<td><div class="ui input inline-edit changed-field"><input class="external-number" type="text" data-value="" value=""></div></td>' + '<td><div class="ui input inline-edit changed-field"><input class="external-aliases" type="text" data-value="" value=""></div></td>' + '<td><div class="ui small basic icon buttons action-buttons">' + "<a href=\"#\" class=\"ui button delete two-steps-delete popuped\" data-value = \"new\" data-content=\"".concat(globalTranslate.bt_ToolTipDelete, "\">") + '<i class="icon trash red"></i></a></div></td>' + '</tr>';
      ModuleBitrix24Integration.$recordsTable.find('tbody > tr:first').before(rowTemplate);
      $("tr#".concat(id, " input")).transition('glow');
      $("tr#".concat(id, " .external-name")).focus();
      ModuleBitrix24Integration.initializeInputmask($("tr#".concat(id, " .external-number")));
      Form.$formObj.form('set value', 'dirrty', Math.random());
      Form.checkValues();
    });
    ModuleBitrix24Integration.$syncLinksButton.on('click', function () {
      ModuleBitrix24Integration.startLinksSync();
    });
    ModuleBitrix24Integration.$rebuildCacheButton.on('click', function () {
      // eslint-disable-next-line no-alert
      if (window.confirm(globalTranslate.mod_b24_i_RebuildCacheConfirm)) {
        ModuleBitrix24Integration.startCacheRebuild();
      }
    });
    $('#open-cards-list option').each(function (index, obj) {
      $(obj).html(globalTranslate["mod_b24_i_OPEN_CARD_" + $(obj).val()]);
    });
  },
  startLinksSync: function startLinksSync() {
    ModuleBitrix24Integration.$syncLinksButton.addClass('loading disabled');
    $.ajax({
      url: window.location.origin + '/pbxcore/api/bitrix-integration/links-sync/start',
      method: 'POST',
      dataType: 'json',
      success: function success(response) {
        if (response.result === true) {
          ModuleBitrix24Integration.$syncLinksStatus.text(globalTranslate.mod_b24_i_SyncLinksStarted);
        } else {
          ModuleBitrix24Integration.$syncLinksButton.removeClass('loading disabled');
          ModuleBitrix24Integration.$syncLinksStatus.text(globalTranslate.mod_b24_i_SyncLinksError);
        }
      },
      error: function error() {
        ModuleBitrix24Integration.$syncLinksButton.removeClass('loading disabled');
        ModuleBitrix24Integration.$syncLinksStatus.text(globalTranslate.mod_b24_i_SyncLinksError);
      }
    });
  },
  updateLinksSyncUI: function updateLinksSyncUI(data) {
    if (!data) {
      return;
    }

    var status = data.status || '';

    if (status === 'running' || status === 'pending') {
      ModuleBitrix24Integration.$syncLinksButton.addClass('loading disabled');
      var text = data.message || '';

      if (data.total > 0) {
        var pct = Math.round(data.progress / data.total * 100);
        text += " (".concat(pct, "%)");
      }

      ModuleBitrix24Integration.$syncLinksStatus.text(text);
    } else if (status === 'done') {
      ModuleBitrix24Integration.$syncLinksButton.removeClass('loading disabled');
      ModuleBitrix24Integration.$syncLinksStatus.text(data.message || globalTranslate.mod_b24_i_SyncLinksDone);
    } else if (status === 'error') {
      ModuleBitrix24Integration.$syncLinksButton.removeClass('loading disabled');
      ModuleBitrix24Integration.$syncLinksStatus.text(data.message || globalTranslate.mod_b24_i_SyncLinksError);
    } else {
      ModuleBitrix24Integration.$syncLinksButton.removeClass('loading disabled');
      ModuleBitrix24Integration.$syncLinksStatus.text('');
    }
  },
  startCacheRebuild: function startCacheRebuild() {
    ModuleBitrix24Integration.$rebuildCacheButton.addClass('loading disabled');
    $.ajax({
      url: window.location.origin + '/pbxcore/api/bitrix-integration/cache-rebuild/start',
      method: 'POST',
      dataType: 'json',
      success: function success(response) {
        if (response.result === true) {
          ModuleBitrix24Integration.$rebuildCacheStatus.text(globalTranslate.mod_b24_i_RebuildCacheStarted);
        } else {
          ModuleBitrix24Integration.$rebuildCacheButton.removeClass('loading disabled');
          ModuleBitrix24Integration.$rebuildCacheStatus.text(globalTranslate.mod_b24_i_RebuildCacheError);
        }
      },
      error: function error() {
        ModuleBitrix24Integration.$rebuildCacheButton.removeClass('loading disabled');
        ModuleBitrix24Integration.$rebuildCacheStatus.text(globalTranslate.mod_b24_i_RebuildCacheError);
      }
    });
  },
  updateCacheRebuildUI: function updateCacheRebuildUI(data) {
    var status = data && data.status || '';

    if (status === 'running' || status === 'pending') {
      ModuleBitrix24Integration.$rebuildCacheButton.addClass('loading disabled');
      ModuleBitrix24Integration.$rebuildCacheStatus.text(data.message || '');
    } else if (status === 'done') {
      ModuleBitrix24Integration.$rebuildCacheButton.removeClass('loading disabled');
      ModuleBitrix24Integration.$rebuildCacheStatus.text(data.message || globalTranslate.mod_b24_i_RebuildCacheDone);
    } else if (status === 'error') {
      ModuleBitrix24Integration.$rebuildCacheButton.removeClass('loading disabled');
      ModuleBitrix24Integration.$rebuildCacheStatus.text(data.message || globalTranslate.mod_b24_i_RebuildCacheError);
    } else {
      ModuleBitrix24Integration.$rebuildCacheButton.removeClass('loading disabled');
      ModuleBitrix24Integration.$rebuildCacheStatus.text('');
    }
  },

  /**
   * Подготавливает список выбора пользователей
   * @param selected
   * @returns {[]}
   */
  makeDropdownList: function makeDropdownList(selected) {
    var values = [];
    $('#open-cards-list option').each(function (index, obj) {
      if (selected === obj.text) {
        values.push({
          name: globalTranslate["mod_b24_i_OPEN_CARD_" + obj.value],
          value: obj.value,
          selected: true
        });
      } else {
        values.push({
          name: globalTranslate["mod_b24_i_OPEN_CARD_" + obj.value],
          value: obj.value
        });
      }
    });
    return values;
  },

  /**
   * Обработка изменения группы в списке
   */
  changeCardModeInList: function changeCardModeInList(value, text, $choice) {
    Form.$formObj.form('set value', 'dirrty', Math.random());
    ModuleBitrix24Integration.$dirrtyField.val(Math.random());
    ModuleBitrix24Integration.$dirrtyField.trigger('change');
  },

  /**
   * Изменение статуса кнопок при изменении статуса модуля
   */
  checkStatusToggle: function checkStatusToggle() {
    if (ModuleBitrix24Integration.$statusToggle.checkbox('is checked')) {
      $('[data-tab = "general"] .disability').removeClass('disabled');
      $('[data-tab = "users"]').removeClass('disabled');
      $('[data-tab = "external_lines"]').removeClass('disabled');
      $('.disability').removeClass('disabled');
      ModuleBitrix24Integration.$moduleStatus.show();
      ModuleBitrix24IntegrationStatusWorker.initialize();
    } else {
      ModuleBitrix24Integration.$moduleStatus.hide();
      $('.disability').addClass('disabled');
      $('[data-tab = "general"] .disability').addClass('disabled');
      $('[data-tab = "users"]').addClass('disabled');
      $('[data-tab = "external_lines"]').addClass('disabled');
    }
  },

  /**
   * Инициализирует красивое представление номеров
   */
  initializeInputmask: function initializeInputmask($el) {
    if (ModuleBitrix24Integration.$maskList === null) {
      // Подготовим таблицу для сортировки
      ModuleBitrix24Integration.$maskList = $.masksSort(InputMaskPatterns, ['#'], /[0-9]|#/, 'mask');
    }

    $el.inputmasks({
      inputmask: {
        definitions: {
          '#': {
            validator: '[0-9]',
            cardinality: 1
          }
        },
        showMaskOnHover: false,
        // oncleared: extension.cbOnClearedMobileNumber,
        oncomplete: ModuleBitrix24Integration.cbOnCompleteNumber,
        // clearIncomplete: true,
        onBeforePaste: ModuleBitrix24Integration.cbOnNumberBeforePaste // regex: /\D+/,

      },
      match: /[0-9]/,
      replace: '9',
      list: ModuleBitrix24Integration.$maskList,
      listKey: 'mask'
    });
  },

  /**
   * Очистка номера перед вставкой от лишних символов
   * @returns {boolean|*|void|string}
   */
  cbOnNumberBeforePaste: function cbOnNumberBeforePaste(pastedValue) {
    return pastedValue.replace(/\D+/g, '');
  },

  /**
   * После ввода номера
   */
  cbOnCompleteNumber: function cbOnCompleteNumber(e) {
    var didEl = $(e.target).closest('tr').find('input.external-aliases');

    if (didEl.val() === '') {
      didEl.val($(e.target).inputmask('unmaskedvalue'));
    }
  },

  /**
   * Колбек перед отправкой формы
   * @param settings
   * @returns {*}
   */
  cbBeforeSendForm: function cbBeforeSendForm(settings) {
    var result = settings;
    result.data = ModuleBitrix24Integration.$formObj.form('get values');
    var arrExternalLines = [];
    $('#external-line-table tr[id]').each(function (index, obj) {
      arrExternalLines.push({
        disabled: $(obj).find('div.checkbox').checkbox('is checked') === false,
        id: $(obj).attr('id'),
        name: $(obj).find('input.external-name').val(),
        number: $(obj).find('input.external-number').val(),
        alias: $(obj).find('input.external-aliases').val()
      });
    });
    result.data.externalLines = JSON.stringify(arrExternalLines);
    result.data.portal = result.data.portal.replace(/^(https?|http):\/\//, '');
    var arrUsers = [];
    $('#extensions-table tr').each(function (index, obj) {
      var uname = $(obj).find('td input[type="checkbox"]').attr('name');

      if (uname === undefined) {
        return;
      }

      arrUsers.push({
        id: $(obj).attr('id'),
        user_id: uname.replace('user-', ''),
        open_card_mode: $(obj).find('td div.select-group').dropdown('get value'),
        disabled: $(obj).find('td div.checkbox').checkbox('is unchecked'),
        comment: $(obj).find('td').eq(3).text()
      });
    });
    result.data.arrUsers = JSON.stringify(arrUsers);
    return result;
  },

  /**
   * Колбек после отправки формы
   */
  cbAfterSendForm: function cbAfterSendForm() {
    ModuleBitrix24IntegrationStatusWorker.initialize();
  },
  initializeForm: function initializeForm() {
    Form.$formObj = ModuleBitrix24Integration.$formObj;
    Form.url = "".concat(globalRootUrl, "module-bitrix24-integration/save");
    Form.validateRules = ModuleBitrix24Integration.validateRules;
    Form.cbBeforeSendForm = ModuleBitrix24Integration.cbBeforeSendForm;
    Form.cbAfterSendForm = ModuleBitrix24Integration.cbAfterSendForm;
    Form.initialize();
  }
};
$(document).ready(function () {
  ModuleBitrix24Integration.initialize();
});
//# sourceMappingURL=data:application/json;charset=utf-8;base64,eyJ2ZXJzaW9uIjozLCJzb3VyY2VzIjpbInNyYy9tb2R1bGUtYml0cml4MjQtaW50ZWdyYXRpb24taW5kZXguanMiXSwibmFtZXMiOlsiTW9kdWxlQml0cml4MjRJbnRlZ3JhdGlvbiIsIiRmb3JtT2JqIiwiJCIsIiRzdWJtaXRCdXR0b24iLCIkc3RhdHVzVG9nZ2xlIiwiJG1vZHVsZVN0YXR1cyIsIiRkaXJydHlGaWVsZCIsIiR1c2Vyc0NoZWNrQm94ZXMiLCIkZ2xvYmFsU2VhcmNoIiwiJHJlY29yZHNUYWJsZSIsIiRhZGROZXdCdXR0b24iLCIkc3luY0xpbmtzQnV0dG9uIiwiJHN5bmNMaW5rc1N0YXR1cyIsImxpbmtzU3luY1BvbGxIYW5kbGUiLCIkcmVidWlsZENhY2hlQnV0dG9uIiwiJHJlYnVpbGRDYWNoZVN0YXR1cyIsIiRlbFJlZ2lvbiIsIiRlbEFwcERhdGEiLCJpbnB1dE51bWJlckpRVFBMIiwiJG1hc2tMaXN0IiwiZ2V0TmV3UmVjb3Jkc0FKQVhVcmwiLCJnbG9iYWxSb290VXJsIiwidmFsaWRhdGVSdWxlcyIsInBvcnRhbCIsImlkZW50aWZpZXIiLCJydWxlcyIsInR5cGUiLCJwcm9tcHQiLCJnbG9iYWxUcmFuc2xhdGUiLCJtb2RfYjI0X2lfVmFsaWRhdGVQb3J0YWxFbXB0eSIsImNsaWVudF9pZCIsImRlcGVuZHMiLCJtb2RfYjI0X2lfVmFsaWRhdGVDbGllbnRJREVtcHR5IiwiY2xpZW50X3NlY3JldCIsIm1vZF9iMjRfaV9WYWxpZGF0ZUNsaWVudFNlY3JldEVtcHR5Iiwib25DaGFuZ2VSZWdpb24iLCJyZWdpb24iLCJ2YWwiLCJmb3JtIiwic2hvdyIsImhpZGUiLCJvbkNoYW5nZUZpZWxkIiwidXBkYXRlQXV0aEluZm8iLCJlIiwiZGF0YSIsIm9yaWdpbmFsRXZlbnQiLCJjb2RlIiwidW5kZWZpbmVkIiwicG9zdCIsInJlc3VsdCIsImNvbnNvbGUiLCJsb2ciLCJwb3B1cCIsImNsb3NlIiwiY2hlY2tib3giLCJpbml0aWFsaXplIiwiY2hlY2tTdGF0dXNUb2dnbGUiLCJ3aW5kb3ciLCJhZGRFdmVudExpc3RlbmVyIiwiaW5pdGlhbGl6ZUZvcm0iLCJvcHRpb25hbFNlbGVjdHMiLCJub3QiLCJkcm9wZG93biIsImNsZWFyYWJsZSIsImNoYW5nZSIsImVhY2giLCJhdHRyIiwidGFiIiwiRGF0YVRhYmxlIiwibGVuZ3RoQ2hhbmdlIiwicGFnaW5nIiwiaW5mbyIsImNvbHVtbnMiLCJvcmRlcmFibGUiLCJzZWFyY2hhYmxlIiwiZHJhd0NhbGxiYWNrIiwiaW5kZXgiLCJvYmoiLCJ2YWx1ZXMiLCJtYWtlRHJvcGRvd25MaXN0Iiwib25DaGFuZ2UiLCJjaGFuZ2VDYXJkTW9kZUluTGlzdCIsInRleHQiLCJwYXJlbnQiLCJvcmRlciIsImxhbmd1YWdlIiwiU2VtYW50aWNMb2NhbGl6YXRpb24iLCJkYXRhVGFibGVMb2NhbGlzYXRpb24iLCJiaW5kIiwib24iLCJDb25maWciLCJwYnhVcmwiLCJ1cmwiLCJvcGVuIiwiTWF0aCIsInJhbmRvbSIsInRyaWdnZXIiLCJrZXlDb2RlIiwibGVuZ3RoIiwiYXBwbHlGaWx0ZXIiLCJkYXRhVGFibGUiLCJzZXJ2ZXJTaWRlIiwicHJvY2Vzc2luZyIsImFqYXgiLCJkYXRhU3JjIiwic0RvbSIsImRlZmVyUmVuZGVyIiwiYkF1dG9XaWR0aCIsImNyZWF0ZWRSb3ciLCJyb3ciLCJ0ZW1wbGF0ZURpc2FibGUiLCJkaXNhYmxlZCIsInRlbXBsYXRlTmFtZSIsIm5hbWUiLCJ0ZW1wbGF0ZU51bWJlciIsIm51bWJlciIsInRlbXBsYXRlRGlkIiwiYWxpYXMiLCJ0ZW1wbGF0ZURlbGV0ZUJ1dHRvbiIsImlkIiwiYnRfVG9vbFRpcERlbGV0ZSIsImVxIiwiaHRtbCIsImluaXRpYWxpemVJbnB1dG1hc2siLCJmaW5kIiwiRm9ybSIsImNoZWNrVmFsdWVzIiwib3JkZXJpbmciLCJ0YXJnZXQiLCJ0cmFuc2l0aW9uIiwiY2xvc2VzdCIsInJlbW92ZUNsYXNzIiwiYWRkQ2xhc3MiLCJwcmV2ZW50RGVmYXVsdCIsInJlbW92ZSIsImFwcGVuZCIsImZsb29yIiwicm93VGVtcGxhdGUiLCJiZWZvcmUiLCJmb2N1cyIsInN0YXJ0TGlua3NTeW5jIiwiY29uZmlybSIsIm1vZF9iMjRfaV9SZWJ1aWxkQ2FjaGVDb25maXJtIiwic3RhcnRDYWNoZVJlYnVpbGQiLCJsb2NhdGlvbiIsIm9yaWdpbiIsIm1ldGhvZCIsImRhdGFUeXBlIiwic3VjY2VzcyIsInJlc3BvbnNlIiwibW9kX2IyNF9pX1N5bmNMaW5rc1N0YXJ0ZWQiLCJtb2RfYjI0X2lfU3luY0xpbmtzRXJyb3IiLCJlcnJvciIsInVwZGF0ZUxpbmtzU3luY1VJIiwic3RhdHVzIiwibWVzc2FnZSIsInRvdGFsIiwicGN0Iiwicm91bmQiLCJwcm9ncmVzcyIsIm1vZF9iMjRfaV9TeW5jTGlua3NEb25lIiwibW9kX2IyNF9pX1JlYnVpbGRDYWNoZVN0YXJ0ZWQiLCJtb2RfYjI0X2lfUmVidWlsZENhY2hlRXJyb3IiLCJ1cGRhdGVDYWNoZVJlYnVpbGRVSSIsIm1vZF9iMjRfaV9SZWJ1aWxkQ2FjaGVEb25lIiwic2VsZWN0ZWQiLCJwdXNoIiwidmFsdWUiLCIkY2hvaWNlIiwiTW9kdWxlQml0cml4MjRJbnRlZ3JhdGlvblN0YXR1c1dvcmtlciIsIiRlbCIsIm1hc2tzU29ydCIsIklucHV0TWFza1BhdHRlcm5zIiwiaW5wdXRtYXNrcyIsImlucHV0bWFzayIsImRlZmluaXRpb25zIiwidmFsaWRhdG9yIiwiY2FyZGluYWxpdHkiLCJzaG93TWFza09uSG92ZXIiLCJvbmNvbXBsZXRlIiwiY2JPbkNvbXBsZXRlTnVtYmVyIiwib25CZWZvcmVQYXN0ZSIsImNiT25OdW1iZXJCZWZvcmVQYXN0ZSIsIm1hdGNoIiwicmVwbGFjZSIsImxpc3QiLCJsaXN0S2V5IiwicGFzdGVkVmFsdWUiLCJkaWRFbCIsImNiQmVmb3JlU2VuZEZvcm0iLCJzZXR0aW5ncyIsImFyckV4dGVybmFsTGluZXMiLCJleHRlcm5hbExpbmVzIiwiSlNPTiIsInN0cmluZ2lmeSIsImFyclVzZXJzIiwidW5hbWUiLCJ1c2VyX2lkIiwib3Blbl9jYXJkX21vZGUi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Q3NCLGFBQS9DO0FBQ0F1RyxJQUFBQSxJQUFJLENBQUNnRSxnQkFBTCxHQUF3QjdMLHlCQUF5QixDQUFDNkwsZ0JBQWxEO0FBQ0FoRSxJQUFBQSxJQUFJLENBQUMyRSxlQUFMLEdBQXVCeE0seUJBQXlCLENBQUN3TSxlQUFqRDtBQUNBM0UsSUFBQUEsSUFBSSxDQUFDdEUsVUFBTDtBQUNBO0FBbGpCZ0MsQ0FBbEM7QUFxakJBckQsQ0FBQyxDQUFDdU0sUUFBRCxDQUFELENBQVlDLEtBQVosQ0FBa0IsWUFBTTtBQUN2QjFNLEVBQUFBLHlCQUF5QixDQUFDdUQsVUFBMUI7QUFDQSxDQUZEIiwic291cmNlc0NvbnRlbnQiOlsiLypcbiAqIENvcHlyaWdodCDCqSBNSUtPIExMQyAtIEFsbCBSaWdodHMgUmVzZXJ2ZWRcbiAqIFVuYXV0aG9yaXplZCBjb3B5aW5nIG9mIHRoaXMgZmlsZSwgdmlhIGFueSBtZWRpdW0gaXMgc3RyaWN0bHkgcHJvaGliaXRlZFxuICogUHJvcHJpZXRhcnkgYW5kIGNvbmZpZGVudGlhbFxuICogV3JpdHRlbiBieSBBbGV4ZXkgUG9ydG5vdiwgNSAyMDIwXG4gKi9cblxuLyogZ2xvYmFsIGdsb2JhbFJvb3RVcmwsIGdsb2JhbFRyYW5zbGF0ZSwgRm9ybSwgU2VtYW50aWNMb2NhbGl6YXRpb24sIElucHV0TWFza1BhdHRlcm5zICAqL1xuXG5jb25zdCBNb2R1bGVCaXRyaXgyNEludGVncmF0aW9uID0ge1xuXHQkZm9ybU9iajogJCgnI21vZHVsZS1iaXRyaXgyNC1pbnRlZ3JhdGlvbi1mb3JtJyksXG5cdCRzdWJtaXRCdXR0b246ICQoJyNzdWJtaXRidXR0b24nKSxcblx0JHN0YXR1c1RvZ2dsZTogJCgnI21vZHVsZS1zdGF0dXMtdG9nZ2xlJyksXG5cdCRtb2R1bGVTdGF0dXM6ICQoJyNzdGF0dXMnKSxcblx0JGRpcnJ0eUZpZWxkOiAkKCcjZGlycnR5JyksXG5cdCR1c2Vyc0NoZWNrQm94ZXM6ICQoJyNleHRlbnNpb25zLXRhYmxlIC5jaGVja2JveCcpLFxuXG5cdCRnbG9iYWxTZWFyY2g6ICQoJyNnbG9iYWxzZWFyY2gnKSxcblx0JHJlY29yZHNUYWJsZTogJCgnI2V4dGVybmFsLWxpbmUtdGFibGUnKSxcblx0JGFkZE5ld0J1dHRvbjogJCgnI2FkZC1uZXctZXh0ZXJuYWwtbGluZS1idXR0b24nKSxcblx0JHN5bmNMaW5rc0J1dHRvbjogJCgnI3N5bmMtbGlua3MtYnV0dG9uJyksXG5cdCRzeW5jTGlua3NTdGF0dXM6ICQoJyNzeW5jLWxpbmtzLXN0YXR1cycpLFxuXHRsaW5rc1N5bmNQb2xsSGFuZGxlOiBudWxsLFxuXHQkcmVidWlsZENhY2hlQnV0dG9uOiAkKCcjcmVidWlsZC1jYWNoZS1idXR0b24nKSxcblx0JHJlYnVpbGRDYWNoZVN0YXR1czogJCgnI3JlYnVpbGQtY2FjaGUtc3RhdHVzJyksXG5cdCRlbFJlZ2lvbjogJCgnI2IyNF9yZWdpb24nKSxcblx0JGVsQXBwRGF0YTogJCgnI2IyNC1hcHAtZGF0YScpLFxuXG5cdGlucHV0TnVtYmVySlFUUEw6ICdpbnB1dC5leHRlcm5hbC1udW1iZXInLFxuXHQkbWFza0xpc3Q6IG51bGwsXG5cdGdldE5ld1JlY29yZHNBSkFYVXJsOiBgJHtnbG9iYWxSb290VXJsfW1vZHVsZS1iaXRyaXgyNC1pbnRlZ3JhdGlvbi9nZXRFeHRlcm5hbExpbmVzYCxcblxuXHR2YWxpZGF0ZVJ1bGVzOiB7XG5cdFx0cG9ydGFsOiB7XG5cdFx0XHRpZGVudGlmaWVyOiAncG9ydGFsJyxcblx0XHRcdHJ1bGVzOiBbXG5cdFx0XHRcdHtcblx0XHRcdFx0XHR0eXBlOiAnZW1wdHknLFxuXHRcdFx0XHRcdHByb21wdDogZ2xvYmFsVHJhbnNsYXRlLm1vZF9iMjRfaV9WYWxpZGF0ZVBvcnRhbEVtcHR5LFxuXHRcdFx0XHR9LFxuXHRcdFx0XSxcblx0XHR9LFxuXHRcdGNsaWVudF9pZDoge1xuXHRcdFx0aWRlbnRpZmllcjogJ2NsaWVudF9pZCcsXG5cdFx0XHRkZXBlbmRzOiAnaXNSRVNUJyxcblx0XHRcdHJ1bGVzOiBbXG5cdFx0XHRcdHtcblx0XHRcdFx0XHR0eXBlOiAnZW1wdHknLFxuXHRcdFx0XHRcdHByb21wdDogZ2xvYmFsVHJhbnNsYXRlLm1vZF9iMjRfaV9WYWxpZGF0ZUNsaWVudElERW1wdHksXG5cdFx0XHRcdH0sXG5cdFx0XHRdLFxuXHRcdH0sXG5cdFx0Y2xpZW50X3NlY3JldDoge1xuXHRcdFx0aWRlbnRpZmllcjogJ2NsaWVudF9zZWNyZXQnLFxuXHRcdFx0ZGVwZW5kczogJ2lzUkVTVCcsXG5cdFx0XHRydWxlczogW1xuXHRcdFx0XHR7XG5cdFx0XHRcdFx0dHlwZTogJ2VtcHR5Jyxcblx0XHRcdFx0XHRwcm9tcHQ6IGdsb2JhbFRyYW5zbGF0ZS5tb2RfYjI0X2lfVmFsaWRhdGVDbGllbnRTZWNyZXRFbXB0eSxcblx0XHRcdFx0fSxcblx0XHRcdF0sXG5cdFx0fSxcblx0fSxcblx0b25DaGFuZ2VSZWdpb24oKXtcblx0XHRsZXQgcmVnaW9uID0gTW9kdWxlQml0cml4MjRJbnRlZ3JhdGlvbi4kZWxSZWdpb24udmFsKCk7XG5cdFx0aWYocmVnaW9uID09PSAnUkVTVF9BUEknKXtcblx0XHRcdE1vZHVsZUJpdHJpeDI0SW50ZWdyYXRpb24uJGZvcm1PYmouZm9ybSgnc2V0IHZhbHVlJywgJ2lzUkVTVCcsIHRydWUpO1xuXHRcdFx0TW9kdWxlQml0cml4MjRJbnRlZ3JhdGlvbi4kZWxBcHBEYXRhLnNob3coKTtcblx0XHR9ZWxzZXtcblx0XHRcdE1vZHVsZUJpdHJpeDI0SW50ZWdyYXRpb24uJGZvcm1PYmouZm9ybSgnc2V0IHZhbHVlJywgJ2lzUkVTVCcsICcnKTtcblx0XHRcdE1vZHVsZUJpdHJpeDI0SW50ZWdyYXRpb24uJGVsQXBwRGF0YS5oaWRlKCk7XG5cdFx0fVxuXHRcdE1vZHVsZUJpdHJpeDI0SW50ZWdyYXRpb24ub25DaGFuZ2VGaWVsZCgpO1xuXHR9LFxuXG5cdHVwZGF0ZUF1dGhJbmZvKGUpIHtcblx0XHRsZXQgZGF0YSA9IGUub3JpZ2luYWxFdmVudC5kYXRhO1xuXHRcdGlmKHR5cGVvZiBkYXRhICE9PSAnc3RyaW5nJyAmJiBkYXRhLmNvZGUgIT09IHVuZGVmaW5lZCl7XG5cdFx0XHRkYXRhLnJlZ2lvbiA9IE1vZHVsZUJpdHJpeDI0SW50ZWdyYXRpb24uJGVsUmVnaW9uLnZhbCgpO1xuXHRcdFx0ZGF0YS5wb3J0YWwgPSAkKCcjcG9ydGFsJykudmFsKCk7XG5cdFx0XHQkLnBvc3QoYCR7Z2xvYmFsUm9vdFVybH1tb2R1bGUtYml0cml4MjQtaW50ZWdyYXRpb24vYWN0aXZhdGVDb2RlYCwgZGF0YSwgZnVuY3Rpb24oIHJlc3VsdCApIHtcblx0XHRcdFx0Y29uc29sZS5sb2cocmVzdWx0KTtcblx0XHRcdH0pO1xuXHRcdFx0TW9kdWxlQml0cml4MjRJbnRlZ3JhdGlvbi5wb3B1cC5jbG9zZSgpO1xuXHRcdH1cblx0fSxcblxuXHRvbkNoYW5nZUZpZWxkKCl7XG5cdFx0aWYoJCgnI2NyZWF0ZS1sZWFkJykuY2hlY2tib3goJ2lzIGNoZWNrZWQnKSl7XG5cdFx0XHQkKCcjbGVhZC10eXBlJykuc2hvdygpXG5cdFx0fWVsc2V7XG5cdFx0XHQkKCcjbGVhZC10eXBlJykuaGlkZSgpXG5cdFx0fVxuXHR9LFxuXHRpbml0aWFsaXplKCkge1xuXHRcdE1vZHVsZUJpdHJpeDI0SW50ZWdyYXRpb24uY2hlY2tTdGF0dXNUb2dnbGUoKTtcblx0XHR3aW5kb3cuYWRkRXZlbnRMaXN0ZW5lcignTW9kdWxlU3RhdHVzQ2hhbmdlZCcsIE1vZHVsZUJpdHJpeDI0SW50ZWdyYXRpb24uY2hlY2tTdGF0dXNUb2dnbGUpO1xuXHRcdE1vZHVsZUJpdHJpeDI0SW50ZWdyYXRpb24uaW5pdGlhbGl6ZUZvcm0oKTtcblx0XHQvLyDQndC10L7QsdGP0LfQsNGC0LXQu9GM0L3Ri9C1INC/0L7Qu9GPOiDQsiBGb21hbnRpYyDQv9GD0L3QutGCINGBINC/0YPRgdGC0YvQvCB2YWx1ZSDigJQg0Y3RgtC+IHBsYWNlaG9sZGVyLFxuXHRcdC8vINCy0YvQsdGA0LDRgtGMINC10LPQviDQvdC10LvRjNC30Y8sINC/0L7RjdGC0L7QvNGDINCx0LXQtyBjbGVhcmFibGUg0LLRi9Cx0YDQsNC90L3QvtC1INC30L3QsNGH0LXQvdC40LVcblx0XHQvLyDQvdC1INGB0LHRgNC+0YHQuNGC0Ywg0L7QsdGA0LDRgtC90L4g0LIgwqvQvdC1INC30LDQtNCw0L3QvsK7LlxuXHRcdGNvbnN0IG9wdGlvbmFsU2VsZWN0cyA9ICdzZWxlY3RbbmFtZT1cInJlc3BvbnNpYmxlTWlzc2VkQ2FsbHNcIl0sIHNlbGVjdFtuYW1lPVwiY2FsbGJhY2tRdWV1ZVwiXSc7XG5cdFx0JCgnLmRyb3Bkb3duJykubm90KG9wdGlvbmFsU2VsZWN0cykuZHJvcGRvd24oKTtcblx0XHQkKG9wdGlvbmFsU2VsZWN0cykuZHJvcGRvd24oeyBjbGVhcmFibGU6IHRydWUgfSk7XG5cblx0XHRNb2R1bGVCaXRyaXgyNEludGVncmF0aW9uLm9uQ2hhbmdlUmVnaW9uKCk7XG5cdFx0TW9kdWxlQml0cml4MjRJbnRlZ3JhdGlvbi5vbkNoYW5nZUZpZWxkKCk7XG5cdFx0TW9kdWxlQml0cml4MjRJbnRlZ3JhdGlvbi4kZWxSZWdpb24uY2hhbmdlKE1vZHVsZUJpdHJpeDI0SW50ZWdyYXRpb24ub25DaGFuZ2VSZWdpb24pO1xuXG5cdFx0JCgnLmF2YXRhcicpLmVhY2goKCkgPT4ge1xuXHRcdFx0aWYgKCQodGhpcykuYXR0cignc3JjJykgPT09ICcnKSB7XG5cdFx0XHRcdCQodGhpcykuYXR0cignc3JjJywgYCR7Z2xvYmFsUm9vdFVybH1hc3NldHMvaW1nL3Vua25vd25QZXJzb24uanBnYCk7XG5cdFx0XHR9XG5cdFx0fSk7XG5cblx0XHQkKCcjZXh0ZW5zaW9ucy1tZW51IC5pdGVtJykudGFiKCk7XG5cblx0XHQkKCcjZXh0ZW5zaW9ucy10YWJsZScpLkRhdGFUYWJsZSh7XG5cdFx0XHRsZW5ndGhDaGFuZ2U6IGZhbHNlLFxuXHRcdFx0cGFnaW5nOiBmYWxzZSxcblx0XHRcdGluZm86IGZhbHNlLFxuXHRcdFx0Y29sdW1uczogW1xuXHRcdFx0XHR7IG9yZGVyYWJsZTogZmFsc2UsIHNlYXJjaGFibGU6IGZhbHNlIH0sXG5cdFx0XHRcdG51bGwsXG5cdFx0XHRcdG51bGwsXG5cdFx0XHRcdG51bGwsXG5cdFx0XHRcdG51bGwsXG5cdFx0XHRdLFxuXHRcdFx0LyoqXG5cdFx0XHQgKiBEcmF3IGV2ZW50IC0gZmlyZWQgb25jZSB0aGUgdGFibGUgaGFzIGNvbXBsZXRlZCBhIGRyYXcuXG5cdFx0XHQgKi9cblx0XHRcdGRyYXdDYWxsYmFjaygpIHtcblx0XHRcdFx0JCgnI2V4dGVuc2lvbnMtdGFibGUgLnNlbGVjdC1ncm91cCcpLmVhY2goKGluZGV4LCBvYmopID0+IHtcblx0XHRcdFx0XHQkKG9iaikuZHJvcGRvd24oe1xuXHRcdFx0XHRcdFx0dmFsdWVzOiBNb2R1bGVCaXRyaXgyNEludGVncmF0aW9uLm1ha2VEcm9wZG93bkxpc3QoJChvYmopLmF0dHIoJ2RhdGEtdmFsdWUnKSksXG5cdFx0XHRcdFx0fSk7XG5cdFx0XHRcdH0pO1xuXHRcdFx0XHQkKCcjZXh0ZW5zaW9ucy10YWJsZSAuc2VsZWN0LWdyb3VwJykuZHJvcGRvd24oe1xuXHRcdFx0XHRcdG9uQ2hhbmdlOiBNb2R1bGVCaXRyaXgyNEludGVncmF0aW9uLmNoYW5nZUNhcmRNb2RlSW5MaXN0LFxuXHRcdFx0XHR9KTtcblxuXHRcdFx0XHQkKCcjZXh0ZW5zaW9ucy10YWJsZSBkaXYudGV4dCcpLmVhY2goKGluZGV4LCBvYmopID0+IHtcblx0XHRcdFx0XHQkKG9iaikudGV4dChnbG9iYWxUcmFuc2xhdGVbJ21vZF9iMjRfaV9PUEVOX0NBUkRfJyskKG9iaikucGFyZW50KCkuYXR0cignZGF0YS12YWx1ZScpXSk7XG5cdFx0XHRcdH0pO1xuXHRcdFx0fSxcblx0XHRcdG9yZGVyOiBbMSwgJ2FzYyddLFxuXHRcdFx0bGFuZ3VhZ2U6IFNlbWFudGljTG9jYWxpemF0aW9uLmRhdGFUYWJsZUxvY2FsaXNhdGlvbixcblx0XHR9KTtcblx0XHQkKHdpbmRvdykuYmluZCgnbWVzc2FnZScsICBNb2R1bGVCaXRyaXgyNEludGVncmF0aW9uLnVwZGF0ZUF1dGhJbmZvKTtcblx0XHQkKFwiI2xvZ2luLWJ1dHRvblwiKS5vbignY2xpY2snLCBmdW5jdGlvbiAoZSkge1xuXHRcdFx0bGV0IHBvcnRhbCAgICAgICA9ICQoJyNwb3J0YWwnKS52YWwoKTtcblx0XHRcdCQucG9zdChgJHtDb25maWcucGJ4VXJsfS9hZG1pbi1jYWJpbmV0L21vZHVsZS1iaXRyaXgyNC1pbnRlZ3JhdGlvbi9nZXRBcHBJZGAsIHsncmVnaW9uJzogJCgnI2IyNF9yZWdpb24nKS52YWwoKX0sIGZ1bmN0aW9uKCBkYXRhICkge1xuXHRcdFx0XHRsZXQgdXJsIFx0XHQgPSBgaHR0cHM6Ly8ke3BvcnRhbH0vb2F1dGgvYXV0aG9yaXplLz9jbGllbnRfaWQ9JHtkYXRhLmNsaWVudF9pZH0mYDtcblx0XHRcdFx0TW9kdWxlQml0cml4MjRJbnRlZ3JhdGlvbi5wb3B1cCA9IHdpbmRvdy5vcGVuKHVybCwgJ0F1dGgnLCAnc2Nyb2xsYmFycywgc3RhdHVzLCByZXNpemFibGUsIHdpZHRoPTc1MCwgaGVpZ2h0PTU4MCcpO1xuXHRcdFx0fSk7XG5cdFx0fSk7XG5cdFx0JCgnI2NyZWF0ZS1sZWFkJykuY2hlY2tib3goe1xuXHRcdFx0b25DaGFuZ2UoKSB7XG5cdFx0XHRcdE1vZHVsZUJpdHJpeDI0SW50ZWdyYXRpb24ub25DaGFuZ2VGaWVsZCgpXG5cdFx0XHR9XG5cdFx0fSk7XG5cdFx0TW9kdWxlQml0cml4MjRJbnRlZ3JhdGlvbi4kdXNlcnNDaGVja0JveGVzLmNoZWNrYm94KHtcblx0XHRcdG9uQ2hhbmdlKCkge1xuXHRcdFx0XHRNb2R1bGVCaXRyaXgyNEludGVncmF0aW9uLiRkaXJydHlGaWVsZC52YWwoTWF0aC5yYW5kb20oKSk7XG5cdFx0XHRcdE1vZHVsZUJpdHJpeDI0SW50ZWdyYXRpb24uJGRpcnJ0eUZpZWxkLnRyaWdnZXIoJ2NoYW5nZScpO1xuXHRcdFx0XHRNb2R1bGVCaXRyaXgyNEludGVncmF0aW9uLm9uQ2hhbmdlRmllbGQoKVxuXHRcdFx0fVxuXHRcdH0pO1xuXHRcdE1vZHVsZUJpdHJpeDI0SW50ZWdyYXRpb24uJHVzZXJzQ2hlY2tCb3hlcy5jaGVja2JveCgnYXR0YWNoIGV2ZW50cycsICcuY2hlY2suYnV0dG9uJywgJ2NoZWNrJyk7XG5cdFx0TW9kdWxlQml0cml4MjRJbnRlZ3JhdGlvbi4kdXNlcnNDaGVja0JveGVzLmNoZWNrYm94KCdhdHRhY2ggZXZlbnRzJywgJy51bmNoZWNrLmJ1dHRvbicsICd1bmNoZWNrJyk7XG5cblx0XHRNb2R1bGVCaXRyaXgyNEludGVncmF0aW9uLiRnbG9iYWxTZWFyY2gub24oJ2tleXVwJywgKGUpID0+IHtcblx0XHRcdGlmIChlLmtleUNvZGUgPT09IDEzXG5cdFx0XHRcdHx8IGUua2V5Q29kZSA9PT0gOFxuXHRcdFx0XHR8fCBNb2R1bGVCaXRyaXgyNEludGVncmF0aW9uLiRnbG9iYWxTZWFyY2gudmFsKCkubGVuZ3RoID09PSAwKSB7XG5cdFx0XHRcdGNvbnN0IHRleHQgPSBgJHtNb2R1bGVCaXRyaXgyNEludGVncmF0aW9uLiRnbG9iYWxTZWFyY2gudmFsKCl9YDtcblx0XHRcdFx0TW9kdWxlQml0cml4MjRJbnRlZ3JhdGlvbi5hcHBseUZpbHRlcih0ZXh0KTtcblx0XHRcdH1cblx0XHR9KTtcblxuXHRcdE1vZHVsZUJpdHJpeDI0SW50ZWdyYXRpb24uJHJlY29yZHNUYWJsZS5kYXRhVGFibGUoe1xuXHRcdFx0c2VydmVyU2lkZTogdHJ1ZSxcblx0XHRcdHByb2Nlc3Npbmc6IHRydWUsXG5cdFx0XHRhamF4OiB7XG5cdFx0XHRcdHVybDogTW9kdWxlQml0cml4MjRJbnRlZ3JhdGlvbi5nZXROZXdSZWNvcmRzQUpBWFVybCxcblx0XHRcdFx0dHlwZTogJ1BPU1QnLFxuXHRcdFx0XHRkYXRhU3JjOiAnZGF0YScsXG5cdFx0XHR9LFxuXHRcdFx0Y29sdW1uczogW1xuXHRcdFx0XHR7IGRhdGE6IG51bGwgfSxcblx0XHRcdFx0eyBkYXRhOiAnbmFtZScgfSxcblx0XHRcdFx0eyBkYXRhOiAnbnVtYmVyJyB9LFxuXHRcdFx0XHR7IGRhdGE6ICdhbGlhcycgfSxcblx0XHRcdFx0eyBkYXRhOiBudWxsIH0sXG5cdFx0XHRdLFxuXHRcdFx0cGFnaW5nOiBmYWxzZSxcblx0XHRcdC8vIHNjcm9sbFk6ICQod2luZG93KS5oZWlnaHQoKSAtIE1vZHVsZUJpdHJpeDI0SW50ZWdyYXRpb24uJHJlY29yZHNUYWJsZS5vZmZzZXQoKS50b3AtMjAwLFxuXHRcdFx0Ly8gc3RhdGVTYXZlOiB0cnVlLFxuXHRcdFx0c0RvbTogJ3J0aXAnLFxuXHRcdFx0ZGVmZXJSZW5kZXI6IHRydWUsXG5cdFx0XHRiQXV0b1dpZHRoOiBmYWxzZSxcblx0XHRcdGluZm86IGZhbHNlLFxuXHRcdFx0Ly8gc2Nyb2xsQ29sbGFwc2U6IHRydWUsXG5cdFx0XHQvLyBzY3JvbGxlcjogdHJ1ZSxcblx0XHRcdC8qKlxuXHRcdFx0ICog0JrQvtC90YHRgtGA0YPQutGC0L7RgCDRgdGC0YDQvtC60Lgg0LfQsNC/0LjRgdC4XG5cdFx0XHQgKiBAcGFyYW0gcm93XG5cdFx0XHQgKiBAcGFyYW0gZGF0YVxuXHRcdFx0ICovXG5cdFx0XHRjcmVhdGVkUm93KHJvdywgZGF0YSkge1xuXHRcdFx0XHRjb25zdCB0ZW1wbGF0ZURpc2FibGUgPSAnPGRpdiBjbGFzcz1cInVpIGZpdHRlZCB0b2dnbGUgY2hlY2tib3hcIj5cXG4nICtcblx0XHRcdFx0XHQnICAgICAgICAgICAgICAgIDxpbnB1dCB0eXBlPVwiY2hlY2tib3hcIiAnKygoKCcnK2RhdGEuZGlzYWJsZWQpPT09JzAnKT8nY2hlY2tlZD1cIlwiJzonJykrJyB0YWJpbmRleD1cIjBcIiBjbGFzcz1cImhpZGRlblwiPiA8bGFiZWw+PC9sYWJlbD5cXG4nICtcblx0XHRcdFx0XHQnICAgICAgICAgICAgICAgIDwvZGl2Pic7XG5cdFx0XHRcdGNvbnN0IHRlbXBsYXRlTmFtZSA9XG5cdFx0XHRcdFx0JzxkaXYgY2xhc3M9XCJ1aSB0cmFuc3BhcmVudCBmbHVpZCBpbnB1dCBpbmxpbmUtZWRpdFwiPicgK1xuXHRcdFx0XHRcdGA8aW5wdXQgY2xhc3M9XCJleHRlcm5hbC1uYW1lXCIgdHlwZT1cInRleHRcIiBkYXRhLXZhbHVlPVwiJHtkYXRhLm5hbWV9XCIgdmFsdWU9XCIke2RhdGEubmFtZX1cIj5gICtcblx0XHRcdFx0XHQnPC9kaXY+JztcblxuXHRcdFx0XHRjb25zdCB0ZW1wbGF0ZU51bWJlciA9XG5cdFx0XHRcdFx0JzxkaXYgY2xhc3M9XCJ1aSB0cmFuc3BhcmVudCBmbHVpZCBpbnB1dCBpbmxpbmUtZWRpdFwiPicgK1xuXHRcdFx0XHRcdGA8aW5wdXQgY2xhc3M9XCJleHRlcm5hbC1udW1iZXJcIiB0eXBlPVwidGV4dFwiIGRhdGEtdmFsdWU9XCIke2RhdGEubnVtYmVyfVwiIHZhbHVlPVwiJHtkYXRhLm51bWJlcn1cIj5gICtcblx0XHRcdFx0XHQnPC9kaXY+JztcblxuXHRcdFx0XHRjb25zdCB0ZW1wbGF0ZURpZCA9XG5cdFx0XHRcdFx0JzxkaXYgY2xhc3M9XCJ1aSB0cmFuc3BhcmVudCBpbnB1dCBpbmxpbmUtZWRpdFwiPicgK1xuXHRcdFx0XHRcdGA8aW5wdXQgY2xhc3M9XCJleHRlcm5hbC1hbGlhc2VzXCIgdHlwZT1cInRleHRcIiBkYXRhLXZhbHVlPVwiJHtkYXRhLmFsaWFzfVwiIHZhbHVlPVwiJHtkYXRhLmFsaWFzfVwiPmAgK1xuXHRcdFx0XHRcdCc8L2Rpdj4nO1xuXG5cdFx0XHRcdGNvbnN0IHRlbXBsYXRlRGVsZXRlQnV0dG9uID0gJzxkaXYgY2xhc3M9XCJ1aSBzbWFsbCBiYXNpYyBpY29uIGJ1dHRvbnMgYWN0aW9uLWJ1dHRvbnNcIj4nICtcblx0XHRcdFx0XHRgPGEgaHJlZj1cIiNcIiBkYXRhLXZhbHVlID0gXCIke2RhdGEuaWR9XCJgICtcblx0XHRcdFx0XHRgIGNsYXNzPVwidWkgYnV0dG9uIGRlbGV0ZSB0d28tc3RlcHMtZGVsZXRlIHBvcHVwZWRcIiBkYXRhLWNvbnRlbnQ9XCIke2dsb2JhbFRyYW5zbGF0ZS5idF9Ub29sVGlwRGVsZXRlfVwiPmAgK1xuXHRcdFx0XHRcdCc8aSBjbGFzcz1cImljb24gdHJhc2ggcmVkXCI+PC9pPjwvYT48L2Rpdj4nO1xuXG5cdFx0XHRcdCQoJ3RkJywgcm93KS5lcSgwKS5odG1sKHRlbXBsYXRlRGlzYWJsZSk7XG5cdFx0XHRcdCQoJ3RkJywgcm93KS5lcSgxKS5odG1sKHRlbXBsYXRlTmFtZSk7XG5cdFx0XHRcdCQoJ3RkJywgcm93KS5lcSgyKS5odG1sKHRlbXBsYXRlTnVtYmVyKTtcblx0XHRcdFx0JCgndGQnLCByb3cpLmVxKDMpLmh0bWwodGVtcGxhdGVEaWQpO1xuXHRcdFx0XHQkKCd0ZCcsIHJvdykuZXEoNCkuaHRtbCh0ZW1wbGF0ZURlbGV0ZUJ1dHRvbik7XG5cdFx0XHR9LFxuXHRcdFx0LyoqXG5cdFx0XHQgKiBEcmF3IGV2ZW50IC0gZmlyZWQgb25jZSB0aGUgdGFibGUgaGFzIGNvbXBsZXRlZCBhIGRyYXcuXG5cdFx0XHQgKi9cblx0XHRcdGRyYXdDYWxsYmFjaygpIHtcblx0XHRcdFx0TW9kdWxlQml0cml4MjRJbnRlZ3JhdGlvbi5pbml0aWFsaXplSW5wdXRtYXNrKCQoTW9kdWxlQml0cml4MjRJbnRlZ3JhdGlvbi5pbnB1dE51bWJlckpRVFBMKSk7XG5cdFx0XHRcdE1vZHVsZUJpdHJpeDI0SW50ZWdyYXRpb24uJHJlY29yZHNUYWJsZS5maW5kKCdkaXYuY2hlY2tib3gnKS5jaGVja2JveChcblx0XHRcdFx0XHR7XG5cdFx0XHRcdFx0XHRvbkNoYW5nZSgpIHtcblx0XHRcdFx0XHRcdFx0Rm9ybS4kZm9ybU9iai5mb3JtKCdzZXQgdmFsdWUnLCAnZGlycnR5JywgTWF0aC5yYW5kb20oKSk7XG5cdFx0XHRcdFx0XHRcdEZvcm0uY2hlY2tWYWx1ZXMoKTtcblx0XHRcdFx0XHRcdH0sXG5cdFx0XHRcdFx0fVxuXHRcdFx0XHQpO1xuXHRcdFx0fSxcblx0XHRcdGxhbmd1YWdlOiBTZW1hbnRpY0xvY2FsaXphdGlvbi5kYXRhVGFibGVMb2NhbGlzYXRpb24sXG5cdFx0XHRvcmRlcmluZzogZmFsc2UsXG5cdFx0fSk7XG5cdFx0TW9kdWxlQml0cml4MjRJbnRlZ3JhdGlvbi5kYXRhVGFibGUgPSBNb2R1bGVCaXRyaXgyNEludGVncmF0aW9uLiRyZWNvcmRzVGFibGUuRGF0YVRhYmxlKCk7XG5cblx0XHQvLyDQlNCy0L7QudC90L7QuSDQutC70LjQuiDQvdCwINC/0L7Qu9C1INCy0LLQvtC00LAg0L3QvtC80LXRgNCwXG5cdFx0JCgnYm9keScpLm9uKCdmb2N1c2luJywgJy5leHRlcm5hbC1uYW1lLCAuZXh0ZXJuYWwtbnVtYmVyLCAuZXh0ZXJuYWwtYWxpYXNlcyAnLCAoZSkgPT4ge1xuXHRcdFx0JChlLnRhcmdldCkudHJhbnNpdGlvbignZ2xvdycpO1xuXHRcdFx0JChlLnRhcmdldCkuY2xvc2VzdCgnZGl2Jylcblx0XHRcdFx0LnJlbW92ZUNsYXNzKCd0cmFuc3BhcmVudCcpXG5cdFx0XHRcdC5hZGRDbGFzcygnY2hhbmdlZC1maWVsZCcpO1xuXHRcdFx0JChlLnRhcmdldCkuYXR0cigncmVhZG9ubHknLCBmYWxzZSk7XG5cdFx0XHRNb2R1bGVCaXRyaXgyNEludGVncmF0aW9uLiRkaXJydHlGaWVsZC52YWwoTWF0aC5yYW5kb20oKSk7XG5cdFx0XHRNb2R1bGVCaXRyaXgyNEludGVncmF0aW9uLiRkaXJydHlGaWVsZC50cmlnZ2VyKCdjaGFuZ2UnKTtcblxuXHRcdFx0Rm9ybS4kZm9ybU9iai5mb3JtKCdzZXQgdmFsdWUnLCAnZGlycnR5JywgTWF0aC5yYW5kb20oKSk7XG5cdFx0XHRGb3JtLmNoZWNrVmFsdWVzKCk7XG5cdFx0fSk7XG5cblx0XHQvLyDQntGC0L/RgNCw0LLQutCwINGE0L7RgNC80Ysg0L3QsCDRgdC10YDQstC10YAg0L/QviDRg9GF0L7QtNGDINGBINC/0L7Qu9GPINCy0LLQvtC00LBcblx0XHQkKCdib2R5Jykub24oJ2ZvY3Vzb3V0JywgJy5leHRlcm5hbC1uYW1lLCAuZXh0ZXJuYWwtbnVtYmVyLCAuZXh0ZXJuYWwtYWxpYXNlcycsIChlKSA9PiB7XG5cdFx0XHQkKGUudGFyZ2V0KS5jbG9zZXN0KCdkaXYnKVxuXHRcdFx0XHQuYWRkQ2xhc3MoJ3RyYW5zcGFyZW50Jylcblx0XHRcdFx0LnJlbW92ZUNsYXNzKCdjaGFuZ2VkLWZpZWxkJyk7XG5cdFx0XHQkKGUudGFyZ2V0KS5hdHRyKCdyZWFkb25seScsIHRydWUpO1xuXHRcdFx0TW9kdWxlQml0cml4MjRJbnRlZ3JhdGlvbi4kZGlycnR5RmllbGQudmFsKE1hdGgucmFuZG9tKCkpO1xuXHRcdFx0TW9kdWxlQml0cml4MjRJbnRlZ3JhdGlvbi4kZGlycnR5RmllbGQudHJpZ2dlcignY2hhbmdlJyk7XG5cblx0XHRcdEZvcm0uJGZvcm1PYmouZm9ybSgnc2V0IHZhbHVlJywgJ2RpcnJ0eScsIE1hdGgucmFuZG9tKCkpO1xuXHRcdFx0Rm9ybS5jaGVja1ZhbHVlcygpO1xuXHRcdH0pO1xuXG5cdFx0Ly8g0JrQu9C40Log0L3QsCDQutC90L7Qv9C60YMg0YPQtNCw0LvQuNGC0Yxcblx0XHQkKCdib2R5Jykub24oJ2NsaWNrJywgJ2EuZGVsZXRlJywgKGUpID0+IHtcblx0XHRcdGUucHJldmVudERlZmF1bHQoKTtcblx0XHRcdCQoZS50YXJnZXQpLmNsb3Nlc3QoJ3RyJykucmVtb3ZlKCk7XG5cdFx0XHRpZiAoTW9kdWxlQml0cml4MjRJbnRlZ3JhdGlvbi4kcmVjb3Jkc1RhYmxlLmZpbmQoJ3Rib2R5ID4gdHInKS5sZW5ndGg9PT0wKXtcblx0XHRcdFx0TW9kdWxlQml0cml4MjRJbnRlZ3JhdGlvbi4kcmVjb3Jkc1RhYmxlLmZpbmQoJ3Rib2R5JykuYXBwZW5kKCc8dHIgY2xhc3M9XCJvZGRcIj48L3RyPicpO1xuXHRcdFx0fVxuXHRcdFx0Rm9ybS4kZm9ybU9iai5mb3JtKCdzZXQgdmFsdWUnLCAnZGlycnR5JywgTWF0aC5yYW5kb20oKSk7XG5cdFx0XHRGb3JtLmNoZWNrVmFsdWVzKCk7XG5cdFx0fSk7XG5cblx0XHQvLyDQlNC+0LHQsNCy0LvQtdC90LjQtSDQvdC+0LLQvtC5INGB0YLRgNC+0LrQuFxuXHRcdE1vZHVsZUJpdHJpeDI0SW50ZWdyYXRpb24uJGFkZE5ld0J1dHRvbi5vbignY2xpY2snLCAoZSkgPT4ge1xuXHRcdFx0ZS5wcmV2ZW50RGVmYXVsdCgpO1xuXHRcdFx0JCgnLmRhdGFUYWJsZXNfZW1wdHknKS5yZW1vdmUoKTtcblx0XHRcdGNvbnN0IGlkID0gYG5ldyR7TWF0aC5mbG9vcihNYXRoLnJhbmRvbSgpICogTWF0aC5mbG9vcig1MDApKX1gO1xuXHRcdFx0Y29uc3Qgcm93VGVtcGxhdGUgPSBgPHRyIGlkPVwiJHtpZH1cIiBjbGFzcz1cImV4dC1saW5lLXJvd1wiPmAgK1xuXHRcdFx0XHQnPHRkPjxkaXYgY2xhc3M9XCJ1aSBmaXR0ZWQgdG9nZ2xlIGNoZWNrYm94XCI+PGlucHV0IHR5cGU9XCJjaGVja2JveFwiIGNoZWNrZWQ9XCJcIiB0YWJpbmRleD1cIjBcIiBjbGFzcz1cImhpZGRlblwiPiA8bGFiZWw+PC9sYWJlbD48L2Rpdj48L3RkPicgK1xuXHRcdFx0XHQnPHRkPjxkaXYgY2xhc3M9XCJ1aSBmbHVpZCBpbnB1dCBpbmxpbmUtZWRpdCBjaGFuZ2VkLWZpZWxkXCI+PGlucHV0IGNsYXNzPVwiZXh0ZXJuYWwtbmFtZVwiIHR5cGU9XCJ0ZXh0XCIgZGF0YS12YWx1ZT1cIlwiIHZhbHVlPVwiXCI+PC9kaXY+PC90ZD4nICtcblx0XHRcdFx0Jzx0ZD48ZGl2IGNsYXNzPVwidWkgaW5wdXQgaW5saW5lLWVkaXQgY2hhbmdlZC1maWVsZFwiPjxpbnB1dCBjbGFzcz1cImV4dGVybmFsLW51bWJlclwiIHR5cGU9XCJ0ZXh0XCIgZGF0YS12YWx1ZT1cIlwiIHZhbHVlPVwiXCI+PC9kaXY+PC90ZD4nICtcblx0XHRcdFx0Jzx0ZD48ZGl2IGNsYXNzPVwidWkgaW5wdXQgaW5saW5lLWVkaXQgY2hhbmdlZC1maWVsZFwiPjxpbnB1dCBjbGFzcz1cImV4dGVybmFsLWFsaWFzZXNcIiB0eXBlPVwidGV4dFwiIGRhdGEtdmFsdWU9XCJcIiB2YWx1ZT1cIlwiPjwvZGl2PjwvdGQ+JyArXG5cdFx0XHRcdCc8dGQ+PGRpdiBjbGFzcz1cInVpIHNtYWxsIGJhc2ljIGljb24gYnV0dG9ucyBhY3Rpb24tYnV0dG9uc1wiPicgK1xuXHRcdFx0XHRgPGEgaHJlZj1cIiNcIiBjbGFzcz1cInVpIGJ1dHRvbiBkZWxldGUgdHdvLXN0ZXBzLWRlbGV0ZSBwb3B1cGVkXCIgZGF0YS12YWx1ZSA9IFwibmV3XCIgZGF0YS1jb250ZW50PVwiJHtnbG9iYWxUcmFuc2xhdGUuYnRfVG9vbFRpcERlbGV0ZX1cIj5gICtcblx0XHRcdFx0JzxpIGNsYXNzPVwiaWNvbiB0cmFzaCByZWRcIj48L2k+PC9hPjwvZGl2PjwvdGQ+JyArXG5cdFx0XHRcdCc8L3RyPic7XG5cdFx0XHRNb2R1bGVCaXRyaXgyNEludGVncmF0aW9uLiRyZWNvcmRzVGFibGUuZmluZCgndGJvZHkgPiB0cjpmaXJzdCcpLmJlZm9yZShyb3dUZW1wbGF0ZSk7XG5cdFx0XHQkKGB0ciMke2lkfSBpbnB1dGApLnRyYW5zaXRpb24oJ2dsb3cnKTtcblx0XHRcdCQoYHRyIyR7aWR9IC5leHRlcm5hbC1uYW1lYCkuZm9jdXMoKTtcblx0XHRcdE1vZHVsZUJpdHJpeDI0SW50ZWdyYXRpb24uaW5pdGlhbGl6ZUlucHV0bWFzaygkKGB0ciMke2lkfSAuZXh0ZXJuYWwtbnVtYmVyYCkpO1xuXHRcdFx0Rm9ybS4kZm9ybU9iai5mb3JtKCdzZXQgdmFsdWUnLCAnZGlycnR5JywgTWF0aC5yYW5kb20oKSk7XG5cdFx0XHRGb3JtLmNoZWNrVmFsdWVzKCk7XG5cdFx0fSk7XG5cblx0XHRNb2R1bGVCaXRyaXgyNEludGVncmF0aW9uLiRzeW5jTGlua3NCdXR0b24ub24oJ2NsaWNrJywgKCkgPT4ge1xuXHRcdFx0TW9kdWxlQml0cml4MjRJbnRlZ3JhdGlvbi5zdGFydExpbmtzU3luYygpO1xuXHRcdH0pO1xuXG5cdFx0TW9kdWxlQml0cml4MjRJbnRlZ3JhdGlvbi4kcmVidWlsZENhY2hlQnV0dG9uLm9uKCdjbGljaycsICgpID0+IHtcblx0XHRcdC8vIGVzbGludC1kaXNhYmxlLW5leHQtbGluZSBuby1hbGVydFxuXHRcdFx0aWYgKHdpbmRvdy5jb25maXJtKGdsb2JhbFRyYW5zbGF0ZS5tb2RfYjI0X2lfUmVidWlsZENhY2hlQ29uZmlybSkpIHtcblx0XHRcdFx0TW9kdWxlQml0cml4MjRJbnRlZ3JhdGlvbi5zdGFydENhY2hlUmVidWlsZCgpO1xuXHRcdFx0fVxuXHRcdH0pO1xuXG5cdFx0JCgnI29wZW4tY2FyZHMtbGlzdCBvcHRpb24nKS5lYWNoKChpbmRleCwgb2JqKSA9PiB7XG5cdFx0XHQkKG9iaikuaHRtbChnbG9iYWxUcmFuc2xhdGVbXCJtb2RfYjI0X2lfT1BFTl9DQVJEX1wiKyQob2JqKS52YWwoKV0pO1xuXHRcdH0pO1xuXHR9LFxuXG5cdHN0YXJ0TGlua3NTeW5jKCkge1xuXHRcdE1vZHVsZUJpdHJpeDI0SW50ZWdyYXRpb24uJHN5bmNMaW5rc0J1dHRvbi5hZGRDbGFzcygnbG9hZGluZyBkaXNhYmxlZCcpO1xuXHRcdCQuYWpheCh7XG5cdFx0XHR1cmw6IHdpbmRvdy5sb2NhdGlvbi5vcmlnaW4gKyAnL3BieGNvcmUvYXBpL2JpdHJpeC1pbnRlZ3JhdGlvbi9saW5rcy1zeW5jL3N0YXJ0Jyxcblx0XHRcdG1ldGhvZDogJ1BPU1QnLFxuXHRcdFx0ZGF0YVR5cGU6ICdqc29uJyxcblx0XHRcdHN1Y2Nlc3MocmVzcG9uc2UpIHtcblx0XHRcdFx0aWYgKHJlc3BvbnNlLnJlc3VsdCA9PT0gdHJ1ZSkge1xuXHRcdFx0XHRcdE1vZHVsZUJpdHJpeDI0SW50ZWdyYXRpb24uJHN5bmNMaW5rc1N0YXR1cy50ZXh0KGdsb2JhbFRyYW5zbGF0ZS5tb2RfYjI0X2lfU3luY0xpbmtzU3RhcnRlZCk7XG5cdFx0XHRcdH0gZWxzZSB7XG5cdFx0XHRcdFx0TW9kdWxlQml0cml4MjRJbnRlZ3JhdGlvbi4kc3luY0xpbmtzQnV0dG9uLnJlbW92ZUNsYXNzKCdsb2FkaW5nIGRpc2FibGVkJyk7XG5cdFx0XHRcdFx0TW9kdWxlQml0cml4MjRJbnRlZ3JhdGlvbi4kc3luY0xpbmtzU3RhdHVzLnRleHQoZ2xvYmFsVHJhbnNsYXRlLm1vZF9iMjRfaV9TeW5jTGlua3NFcnJvcik7XG5cdFx0XHRcdH1cblx0XHRcdH0sXG5cdFx0XHRlcnJvcigpIHtcblx0XHRcdFx0TW9kdWxlQml0cml4MjRJbnRlZ3JhdGlvbi4kc3luY0xpbmtzQnV0dG9uLnJlbW92ZUNsYXNzKCdsb2FkaW5nIGRpc2FibGVkJyk7XG5cdFx0XHRcdE1vZHVsZUJpdHJpeDI0SW50ZWdyYXRpb24uJHN5bmNMaW5rc1N0YXR1cy50ZXh0KGdsb2JhbFRyYW5zbGF0ZS5tb2RfYjI0X2lfU3luY0xpbmtzRXJyb3IpO1xuXHRcdFx0fVxuXHRcdH0pO1xuXHR9LFxuXG5cdHVwZGF0ZUxpbmtzU3luY1VJKGRhdGEpIHtcblx0XHRpZiAoIWRhdGEpIHtcblx0XHRcdHJldHVybjtcblx0XHR9XG5cdFx0Y29uc3Qgc3RhdHVzID0gZGF0YS5zdGF0dXMgfHwgJyc7XG5cdFx0aWYgKHN0YXR1cyA9PT0gJ3J1bm5pbmcnIHx8IHN0YXR1cyA9PT0gJ3BlbmRpbmcnKSB7XG5cdFx0XHRNb2R1bGVCaXRyaXgyNEludGVncmF0aW9uLiRzeW5jTGlua3NCdXR0b24uYWRkQ2xhc3MoJ2xvYWRpbmcgZGlzYWJsZWQnKTtcblx0XHRcdGxldCB0ZXh0ID0gZGF0YS5tZXNzYWdlIHx8ICcnO1xuXHRcdFx0aWYgKGRhdGEudG90YWwgPiAwKSB7XG5cdFx0XHRcdGNvbnN0IHBjdCA9IE1hdGgucm91bmQoZGF0YS5wcm9ncmVzcyAvIGRhdGEudG90YWwgKiAxMDApO1xuXHRcdFx0XHR0ZXh0ICs9IGAgKCR7cGN0fSUpYDtcblx0XHRcdH1cblx0XHRcdE1vZHVsZUJpdHJpeDI0SW50ZWdyYXRpb24uJHN5bmNMaW5rc1N0YXR1cy50ZXh0KHRleHQpO1xuXHRcdH0gZWxzZSBpZiAoc3RhdHVzID09PSAnZG9uZScpIHtcblx0XHRcdE1vZHVsZUJpdHJpeDI0SW50ZWdyYXRpb24uJHN5bmNMaW5rc0J1dHRvbi5yZW1vdmVDbGFzcygnbG9hZGluZyBkaXNhYmxlZCcpO1xuXHRcdFx0TW9kdWxlQml0cml4MjRJbnRlZ3JhdGlvbi4kc3luY0xpbmtzU3RhdHVzLnRleHQoZGF0YS5tZXNzYWdlIHx8IGdsb2JhbFRyYW5zbGF0ZS5tb2RfYjI0X2lfU3luY0xpbmtzRG9uZSk7XG5cdFx0fSBlbHNlIGlmIChzdGF0dXMgPT09ICdlcnJvcicpIHtcblx0XHRcdE1vZHVsZUJpdHJpeDI0SW50ZWdyYXRpb24uJHN5bmNMaW5rc0J1dHRvbi5yZW1vdmVDbGFzcygnbG9hZGluZyBkaXNhYmxlZCcpO1xuXHRcdFx0TW9kdWxlQml0cml4MjRJbnRlZ3JhdGlvbi4kc3luY0xpbmtzU3RhdHVzLnRleHQoZGF0YS5tZXNzYWdlIHx8IGdsb2JhbFRyYW5zbGF0ZS5tb2RfYjI0X2lfU3luY0xpbmtzRXJyb3IpO1xuXHRcdH0gZWxzZSB7XG5cdFx0XHRNb2R1bGVCaXRyaXgyNEludGVncmF0aW9uLiRzeW5jTGlua3NCdXR0b24ucmVtb3ZlQ2xhc3MoJ2xvYWRpbmcgZGlzYWJsZWQnKTtcblx0XHRcdE1vZHVsZUJpdHJpeDI0SW50ZWdyYXRpb24uJHN5bmNMaW5rc1N0YXR1cy50ZXh0KCcnKTtcblx0XHR9XG5cdH0sXG5cblx0c3RhcnRDYWNoZVJlYnVpbGQoKSB7XG5cdFx0TW9kdWxlQml0cml4MjRJbnRlZ3JhdGlvbi4kcmVidWlsZENhY2hlQnV0dG9uLmFkZENsYXNzKCdsb2FkaW5nIGRpc2FibGVkJyk7XG5cdFx0JC5hamF4KHtcblx0XHRcdHVybDogd2luZG93LmxvY2F0aW9uLm9yaWdpbiArICcvcGJ4Y29yZS9hcGkvYml0cml4LWludGVncmF0aW9uL2NhY2hlLXJlYnVpbGQvc3RhcnQnLFxuXHRcdFx0bWV0aG9kOiAnUE9TVCcsXG5cdFx0XHRkYXRhVHlwZTogJ2pzb24nLFxuXHRcdFx0c3VjY2VzcyhyZXNwb25zZSkge1xuXHRcdFx0XHRpZiAocmVzcG9uc2UucmVzdWx0ID09PSB0cnVlKSB7XG5cdFx0XHRcdFx0TW9kdWxlQml0cml4MjRJbnRlZ3JhdGlvbi4kcmVidWlsZENhY2hlU3RhdHVzLnRleHQoZ2xvYmFsVHJhbnNsYXRlLm1vZF9iMjRfaV9SZWJ1aWxkQ2FjaGVTdGFydGVkKTtcblx0XHRcdFx0fSBlbHNlIHtcblx0XHRcdFx0XHRNb2R1bGVCaXRyaXgyNEludGVncmF0aW9uLiRyZWJ1aWxkQ2FjaGVCdXR0b24ucmVtb3ZlQ2xhc3MoJ2xvYWRpbmcgZGlzYWJsZWQnKTtcblx0XHRcdFx0XHRNb2R1bGVCaXRyaXgyNEludGVncmF0aW9uLiRyZWJ1aWxkQ2FjaGVTdGF0dXMudGV4dChnbG9iYWxUcmFuc2xhdGUubW9kX2IyNF9pX1JlYnVpbGRDYWNoZUVycm9yKTtcblx0XHRcdFx0fVxuXHRcdFx0fSxcblx0XHRcdGVycm9yKCkge1xuXHRcdFx0XHRNb2R1bGVCaXRyaXgyNEludGVncmF0aW9uLiRyZWJ1aWxkQ2FjaGVCdXR0b24ucmVtb3ZlQ2xhc3MoJ2xvYWRpbmcgZGlzYWJsZWQnKTtcblx0XHRcdFx0TW9kdWxlQml0cml4MjRJbnRlZ3JhdGlvbi4kcmVidWlsZENhY2hlU3RhdHVzLnRleHQoZ2xvYmFsVHJhbnNsYXRlLm1vZF9iMjRfaV9SZWJ1aWxkQ2FjaGVFcnJvcik7XG5cdFx0XHR9XG5cdFx0fSk7XG5cdH0sXG5cblx0dXBkYXRlQ2FjaGVSZWJ1aWxkVUkoZGF0YSkge1xuXHRcdGNvbnN0IHN0YXR1cyA9IChkYXRhICYmIGRhdGEuc3RhdHVzKSB8fCAnJztcblx0XHRpZiAoc3RhdHVzID09PSAncnVubmluZycgfHwgc3RhdHVzID09PSAncGVuZGluZycpIHtcblx0XHRcdE1vZHVsZUJpdHJpeDI0SW50ZWdyYXRpb24uJHJlYnVpbGRDYWNoZUJ1dHRvbi5hZGRDbGFzcygnbG9hZGluZyBkaXNhYmxlZCcpO1xuXHRcdFx0TW9kdWxlQml0cml4MjRJbnRlZ3JhdGlvbi4kcmVidWlsZENhY2hlU3RhdHVzLnRleHQoZGF0YS5tZXNzYWdlIHx8ICcnKTtcblx0XHR9IGVsc2UgaWYgKHN0YXR1cyA9PT0gJ2RvbmUnKSB7XG5cdFx0XHRNb2R1bGVCaXRyaXgyNEludGVncmF0aW9uLiRyZWJ1aWxkQ2FjaGVCdXR0b24ucmVtb3ZlQ2xhc3MoJ2xvYWRpbmcgZGlzYWJsZWQnKTtcblx0XHRcdE1vZHVsZUJpdHJpeDI0SW50ZWdyYXRpb24uJHJlYnVpbGRDYWNoZVN0YXR1cy50ZXh0KGRhdGEubWVzc2FnZSB8fCBnbG9iYWxUcmFuc2xhdGUubW9kX2IyNF9pX1JlYnVpbGRDYWNoZURvbmUpO1xuXHRcdH0gZWxzZSBpZiAoc3RhdHVzID09PSAnZXJyb3InKSB7XG5cdFx0XHRNb2R1bGVCaXRyaXgyNEludGVncmF0aW9uLiRyZWJ1aWxkQ2FjaGVCdXR0b24ucmVtb3ZlQ2xhc3MoJ2xvYWRpbmcgZGlzYWJsZWQnKTtcblx0XHRcdE1vZHVsZUJpdHJpeDI0SW50ZWdyYXRpb24uJHJlYnVpbGRDYWNoZVN0YXR1cy50ZXh0KGRhdGEubWVzc2FnZSB8fCBnbG9iYWxUcmFuc2xhdGUubW9kX2IyNF9pX1JlYnVpbGRDYWNoZUVycm9yKTtcblx0XHR9IGVsc2Uge1xuXHRcdFx0TW9kdWxlQml0cml4MjRJbnRlZ3JhdGlvbi4kcmVidWlsZENhY2hlQnV0dG9uLnJlbW92ZUNsYXNzKCdsb2FkaW5nIGRpc2FibGVkJyk7XG5cdFx0XHRNb2R1bGVCaXRyaXgyNEludGVncmF0aW9uLiRyZWJ1aWxkQ2FjaGVTdGF0dXMudGV4dCgnJyk7XG5cdFx0fVxuXHR9LFxuXG5cdC8qKlxuXHQgKiDQn9C+0LTQs9C+0YLQsNCy0LvQuNCy0LDQtdGCINGB0L/QuNGB0L7QuiDQstGL0LHQvtGA0LAg0L/QvtC70YzQt9C+0LLQsNGC0LXQu9C10Llcblx0ICogQHBhcmFtIHNlbGVjdGVkXG5cdCAqIEByZXR1cm5zIHtbXX1cblx0ICovXG5cdG1ha2VEcm9wZG93bkxpc3Qoc2VsZWN0ZWQpIHtcblx0XHRjb25zdCB2YWx1ZXMgPSBbXTtcblx0XHQkKCcjb3Blbi1jYXJkcy1saXN0IG9wdGlvbicpLmVhY2goKGluZGV4LCBvYmopID0+IHtcblx0XHRcdGlmIChzZWxlY3RlZCA9PT0gb2JqLnRleHQpIHtcblx0XHRcdFx0dmFsdWVzLnB1c2goe1xuXHRcdFx0XHRcdG5hbWU6IGdsb2JhbFRyYW5zbGF0ZVtcIm1vZF9iMjRfaV9PUEVOX0NBUkRfXCIrb2JqLnZhbHVlXSxcblx0XHRcdFx0XHR2YWx1ZTogb2JqLnZhbHVlLFxuXHRcdFx0XHRcdHNlbGVjdGVkOiB0cnVlLFxuXHRcdFx0XHR9KTtcblx0XHRcdH0gZWxzZSB7XG5cdFx0XHRcdHZhbHVlcy5wdXNoKHtcblx0XHRcdFx0XHRuYW1lOiBnbG9iYWxUcmFuc2xhdGVbXCJtb2RfYjI0X2lfT1BFTl9DQVJEX1wiK29iai52YWx1ZV0sXG5cdFx0XHRcdFx0dmFsdWU6IG9iai52YWx1ZSxcblx0XHRcdFx0fSk7XG5cdFx0XHR9XG5cdFx0fSk7XG5cdFx0cmV0dXJuIHZhbHVlcztcblx0fSxcblxuXHQvKipcblx0ICog0J7QsdGA0LDQsdC+0YLQutCwINC40LfQvNC10L3QtdC90LjRjyDQs9GA0YPQv9C/0Ysg0LIg0YHQv9C40YHQutC1XG5cdCAqL1xuXHRjaGFuZ2VDYXJkTW9kZUluTGlzdCh2YWx1ZSwgdGV4dCwgJGNob2ljZSkge1xuXHRcdEZvcm0uJGZvcm1PYmouZm9ybSgnc2V0IHZhbHVlJywgJ2RpcnJ0eScsIE1hdGgucmFuZG9tKCkpO1xuXHRcdE1vZHVsZUJpdHJpeDI0SW50ZWdyYXRpb24uJGRpcnJ0eUZpZWxkLnZhbChNYXRoLnJhbmRvbSgpKTtcblx0XHRNb2R1bGVCaXRyaXgyNEludGVncmF0aW9uLiRkaXJydHlGaWVsZC50cmlnZ2VyKCdjaGFuZ2UnKTtcblx0fSxcblxuXHQvKipcblx0ICog0JjQt9C80LXQvdC10L3QuNC1INGB0YLQsNGC0YPRgdCwINC60L3QvtC/0L7QuiDQv9GA0Lgg0LjQt9C80LXQvdC10L3QuNC4INGB0YLQsNGC0YPRgdCwINC80L7QtNGD0LvRj1xuXHQgKi9cblx0Y2hlY2tTdGF0dXNUb2dnbGUoKSB7XG5cdFx0aWYgKE1vZHVsZUJpdHJpeDI0SW50ZWdyYXRpb24uJHN0YXR1c1RvZ2dsZS5jaGVja2JveCgnaXMgY2hlY2tlZCcpKSB7XG5cdFx0XHQkKCdbZGF0YS10YWIgPSBcImdlbmVyYWxcIl0gLmRpc2FiaWxpdHknKS5yZW1vdmVDbGFzcygnZGlzYWJsZWQnKTtcblx0XHRcdCQoJ1tkYXRhLXRhYiA9IFwidXNlcnNcIl0nKS5yZW1vdmVDbGFzcygnZGlzYWJsZWQnKTtcblx0XHRcdCQoJ1tkYXRhLXRhYiA9IFwiZXh0ZXJuYWxfbGluZXNcIl0nKS5yZW1vdmVDbGFzcygnZGlzYWJsZWQnKTtcblx0XHRcdCQoJy5kaXNhYmlsaXR5JykucmVtb3ZlQ2xhc3MoJ2Rpc2FibGVkJyk7XG5cblx0XHRcdE1vZHVsZUJpdHJpeDI0SW50ZWdyYXRpb24uJG1vZHVsZVN0YXR1cy5zaG93KCk7XG5cdFx0XHRNb2R1bGVCaXRyaXgyNEludGVncmF0aW9uU3RhdHVzV29ya2VyLmluaXRpYWxpemUoKTtcblx0XHR9IGVsc2Uge1xuXHRcdFx0TW9kdWxlQml0cml4MjRJbnRlZ3JhdGlvbi4kbW9kdWxlU3RhdHVzLmhpZGUoKTtcblx0XHRcdCQoJy5kaXNhYmlsaXR5JykuYWRkQ2xhc3MoJ2Rpc2FibGVkJyk7XG5cdFx0XHQkKCdbZGF0YS10YWIgPSBcImdlbmVyYWxcIl0gLmRpc2FiaWxpdHknKS5hZGRDbGFzcygnZGlzYWJsZWQnKTtcblx0XHRcdCQoJ1tkYXRhLXRhYiA9IFwidXNlcnNcIl0nKS5hZGRDbGFzcygnZGlzYWJsZWQnKTtcblx0XHRcdCQoJ1tkYXRhLXRhYiA9IFwiZXh0ZXJuYWxfbGluZXNcIl0nKS5hZGRDbGFzcygnZGlzYWJsZWQnKTtcblx0XHR9XG5cdH0sXG5cblx0LyoqXG5cdCAqINCY0L3QuNGG0LjQsNC70LjQt9C40YDRg9C10YIg0LrRgNCw0YHQuNCy0L7QtSDQv9GA0LXQtNGB0YLQsNCy0LvQtdC90LjQtSDQvdC+0LzQtdGA0L7QslxuXHQgKi9cblx0aW5pdGlhbGl6ZUlucHV0bWFzaygkZWwpIHtcblx0XHRpZiAoTW9kdWxlQml0cml4MjRJbnRlZ3JhdGlvbi4kbWFza0xpc3QgPT09IG51bGwpIHtcblx0XHRcdC8vINCf0L7QtNCz0L7RgtC+0LLQuNC8INGC0LDQsdC70LjRhtGDINC00LvRjyDRgdC+0YDRgtC40YDQvtCy0LrQuFxuXHRcdFx0TW9kdWxlQml0cml4MjRJbnRlZ3JhdGlvbi4kbWFza0xpc3QgPSAkLm1hc2tzU29ydChJbnB1dE1hc2tQYXR0ZXJucywgWycjJ10sIC9bMC05XXwjLywgJ21hc2snKTtcblx0XHR9XG5cdFx0JGVsLmlucHV0bWFza3Moe1xuXHRcdFx0aW5wdXRtYXNrOiB7XG5cdFx0XHRcdGRlZmluaXRpb25zOiB7XG5cdFx0XHRcdFx0JyMnOiB7XG5cdFx0XHRcdFx0XHR2YWxpZGF0b3I6ICdbMC05XScsXG5cdFx0XHRcdFx0XHRjYXJkaW5hbGl0eTogMSxcblx0XHRcdFx0XHR9LFxuXHRcdFx0XHR9LFxuXHRcdFx0XHRzaG93TWFza09uSG92ZXI6IGZhbHNlLFxuXHRcdFx0XHQvLyBvbmNsZWFyZWQ6IGV4dGVuc2lvbi5jYk9uQ2xlYXJlZE1vYmlsZU51bWJlcixcblx0XHRcdFx0b25jb21wbGV0ZTogTW9kdWxlQml0cml4MjRJbnRlZ3JhdGlvbi5jYk9uQ29tcGxldGVOdW1iZXIsXG5cdFx0XHRcdC8vIGNsZWFySW5jb21wbGV0ZTogdHJ1ZSxcblx0XHRcdFx0b25CZWZvcmVQYXN0ZTogTW9kdWxlQml0cml4MjRJbnRlZ3JhdGlvbi5jYk9uTnVtYmVyQmVmb3JlUGFzdGUsXG5cdFx0XHRcdC8vIHJlZ2V4OiAvXFxEKy8sXG5cdFx0XHR9LFxuXHRcdFx0bWF0Y2g6IC9bMC05XS8sXG5cdFx0XHRyZXBsYWNlOiAnOScsXG5cdFx0XHRsaXN0OiBNb2R1bGVCaXRyaXgyNEludGVncmF0aW9uLiRtYXNrTGlzdCxcblx0XHRcdGxpc3RLZXk6ICdtYXNrJyxcblxuXHRcdH0pO1xuXHR9LFxuXHQvKipcblx0ICog0J7Rh9C40YHRgtC60LAg0L3QvtC80LXRgNCwINC/0LXRgNC10LQg0LLRgdGC0LDQstC60L7QuSDQvtGCINC70LjRiNC90LjRhSDRgdC40LzQstC+0LvQvtCyXG5cdCAqIEByZXR1cm5zIHtib29sZWFufCp8dm9pZHxzdHJpbmd9XG5cdCAqL1xuXHRjYk9uTnVtYmVyQmVmb3JlUGFzdGUocGFzdGVkVmFsdWUpIHtcblx0XHRyZXR1cm4gcGFzdGVkVmFsdWUucmVwbGFjZSgvXFxEKy9nLCAnJyk7XG5cdH0sXG5cdC8qKlxuXHQgKiDQn9C+0YHQu9C1INCy0LLQvtC00LAg0L3QvtC80LXRgNCwXG5cdCAqL1xuXHRjYk9uQ29tcGxldGVOdW1iZXIoZSl7XG5cdFx0Y29uc3QgZGlkRWwgPSAkKGUudGFyZ2V0KS5jbG9zZXN0KCd0cicpLmZpbmQoJ2lucHV0LmV4dGVybmFsLWFsaWFzZXMnKTtcblx0XHRpZiAoZGlkRWwudmFsKCk9PT0nJyl7XG5cdFx0XHRkaWRFbC52YWwoJChlLnRhcmdldCkuaW5wdXRtYXNrKCd1bm1hc2tlZHZhbHVlJykpO1xuXHRcdH1cblx0fSxcblx0LyoqXG5cdCAqINCa0L7Qu9Cx0LXQuiDQv9C10YDQtdC0INC+0YLQv9GA0LDQstC60L7QuSDRhNC+0YDQvNGLXG5cdCAqIEBwYXJhbSBzZXR0aW5nc1xuXHQgKiBAcmV0dXJucyB7Kn1cblx0ICovXG5cdGNiQmVmb3JlU2VuZEZvcm0oc2V0dGluZ3MpIHtcblx0XHRjb25zdCByZXN1bHQgPSBzZXR0aW5ncztcblx0XHRyZXN1bHQuZGF0YSA9IE1vZHVsZUJpdHJpeDI0SW50ZWdyYXRpb24uJGZvcm1PYmouZm9ybSgnZ2V0IHZhbHVlcycpO1xuXG5cdFx0Y29uc3QgYXJyRXh0ZXJuYWxMaW5lcyA9IFtdO1xuXHRcdCQoJyNleHRlcm5hbC1saW5lLXRhYmxlIHRyW2lkXScpLmVhY2goKGluZGV4LCBvYmopID0+IHtcblx0XHRcdGFyckV4dGVybmFsTGluZXMucHVzaCh7XG5cdFx0XHRcdGRpc2FibGVkOiAkKG9iaikuZmluZCgnZGl2LmNoZWNrYm94JykuY2hlY2tib3goJ2lzIGNoZWNrZWQnKSA9PT0gZmFsc2UsXG5cdFx0XHRcdGlkOiAkKG9iaikuYXR0cignaWQnKSxcblx0XHRcdFx0bmFtZTogJChvYmopLmZpbmQoJ2lucHV0LmV4dGVybmFsLW5hbWUnKS52YWwoKSxcblx0XHRcdFx0bnVtYmVyOiAkKG9iaikuZmluZCgnaW5wdXQuZXh0ZXJuYWwtbnVtYmVyJykudmFsKCksXG5cdFx0XHRcdGFsaWFzOiAkKG9iaikuZmluZCgnaW5wdXQuZXh0ZXJuYWwtYWxpYXNlcycpLnZhbCgpLFxuXHRcdFx0fSk7XG5cdFx0fSk7XG5cdFx0cmVzdWx0LmRhdGEuZXh0ZXJuYWxMaW5lcyA9IEpTT04uc3RyaW5naWZ5KGFyckV4dGVybmFsTGluZXMpO1xuXHRcdHJlc3VsdC5kYXRhLnBvcnRhbCA9IHJlc3VsdC5kYXRhLnBvcnRhbC5yZXBsYWNlKC9eKGh0dHBzP3xodHRwKTpcXC9cXC8vLCAnJyk7XG5cblx0XHRjb25zdCBhcnJVc2VycyA9IFtdO1xuXHRcdCQoJyNleHRlbnNpb25zLXRhYmxlIHRyJykuZWFjaCgoaW5kZXgsIG9iaikgPT4ge1xuXHRcdFx0bGV0IHVuYW1lID0gJChvYmopLmZpbmQoJ3RkIGlucHV0W3R5cGU9XCJjaGVja2JveFwiXScpLmF0dHIoJ25hbWUnKTtcblx0XHRcdGlmKHVuYW1lID09PSB1bmRlZmluZWQpe1xuXHRcdFx0XHRyZXR1cm47XG5cdFx0XHR9XG5cdFx0XHRhcnJVc2Vycy5wdXNoKHtcblx0XHRcdFx0aWQ6ICQob2JqKS5hdHRyKCdpZCcpLFxuXHRcdFx0XHR1c2VyX2lkOiB1bmFtZS5yZXBsYWNlKCd1c2VyLScsJycpLFxuXHRcdFx0XHRvcGVuX2NhcmRfbW9kZTogJChvYmopLmZpbmQoJ3RkIGRpdi5zZWxlY3QtZ3JvdXAnKS5kcm9wZG93bignZ2V0IHZhbHVlJyksXG5cdFx0XHRcdGRpc2FibGVkOiAkKG9iaikuZmluZCgndGQgZGl2LmNoZWNrYm94JykuY2hlY2tib3goJ2lzIHVuY2hlY2tlZCcpLFxuXHRcdFx0XHRjb21tZW50OiAkKG9iaikuZmluZCgndGQnKS5lcSgzKS50ZXh0KClcblx0XHRcdH0pO1xuXHRcdH0pO1xuXHRcdHJlc3VsdC5kYXRhLmFyclVzZXJzID0gSlNPTi5zdHJpbmdpZnkoYXJyVXNlcnMpO1xuXHRcdHJldHVybiByZXN1bHQ7XG5cdH0sXG5cblx0LyoqXG5cdCAqINCa0L7Qu9Cx0LXQuiDQv9C+0YHQu9C1INC+0YLQv9GA0LDQstC60Lgg0YTQvtGA0LzRi1xuXHQgKi9cblx0Y2JBZnRlclNlbmRGb3JtKCkge1xuXHRcdE1vZHVsZUJpdHJpeDI0SW50ZWdyYXRpb25TdGF0dXNXb3JrZXIuaW5pdGlhbGl6ZSgpO1xuXHR9LFxuXHRpbml0aWFsaXplRm9ybSgpIHtcblx0XHRGb3JtLiRmb3JtT2JqID0gTW9kdWxlQml0cml4MjRJbnRlZ3JhdGlvbi4kZm9ybU9iajtcblx0XHRGb3JtLnVybCA9IGAke2dsb2JhbFJvb3RVcmx9bW9kdWxlLWJpdHJpeDI0LWludGVncmF0aW9uL3NhdmVgO1xuXHRcdEZvcm0udmFsaWRhdGVSdWxlcyA9IE1vZHVsZUJpdHJpeDI0SW50ZWdyYXRpb24udmFsaWRhdGVSdWxlcztcblx0XHRGb3JtLmNiQmVmb3JlU2VuZEZvcm0gPSBNb2R1bGVCaXRyaXgyNEludGVncmF0aW9uLmNiQmVmb3JlU2VuZEZvcm07XG5cdFx0Rm9ybS5jYkFmdGVyU2VuZEZvcm0gPSBNb2R1bGVCaXRyaXgyNEludGVncmF0aW9uLmNiQWZ0ZXJTZW5kRm9ybTtcblx0XHRGb3JtLmluaXRpYWxpemUoKTtcblx0fSxcbn07XG5cbiQoZG9jdW1lbnQpLnJlYWR5KCgpID0+IHtcblx0TW9kdWxlQml0cml4MjRJbnRlZ3JhdGlvbi5pbml0aWFsaXplKCk7XG59KTtcblxuIl19