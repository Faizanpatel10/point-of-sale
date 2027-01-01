// Served from this PC alongside style.css so no view needs an inline script
// or onclick attribute, and Content-Security-Policy can forbid unsafe-inline.
(function () {
  var clock = document.getElementById('shop-clock');
  if (clock) {
    var pad = function (n) { return n < 10 ? '0' + n : String(n); };
    var tick = function () {
      var now = new Date();
      clock.textContent = pad(now.getHours()) + ':' + pad(now.getMinutes()) + ':' + pad(now.getSeconds());
    };
    tick();
    setInterval(tick, 1000);
  }

  document.querySelectorAll('[data-print]').forEach(function (button) {
    button.addEventListener('click', function () {
      window.print();
    });
  });

  // Till screen: barcode scanner capture, focus management, quantity/price
  // auto-submit, and amount helpers.
  var entryForm = document.getElementById('entry-form');
  var entry = document.getElementById('entry');
  if (entryForm && entry) {
    var buffer = '';
    var last = 0;
    document.addEventListener('keydown', function (event) {
      if (event.target !== entry && event.target.closest('input, textarea, select')) return;
      var now = Date.now();
      if (now - last > 100) buffer = '';
      last = now;
      if (event.key === 'Enter') {
        if (buffer.length >= 4 && document.activeElement !== entry) {
          event.preventDefault();
          entry.value = buffer;
          entryForm.submit();
        }
        buffer = '';
      } else if (event.key.length === 1) {
        buffer += event.key;
      }
    });

    var focusTarget = document.querySelector('[data-focus]') || entry;
    focusTarget.focus();
    document.addEventListener('click', function (event) {
      if (event.target.closest('input, select, button, a, summary')) return;
      focusTarget.focus();
    });

    document.querySelectorAll('.qty-form .qty, .price-form .price').forEach(function (field) {
      field.addEventListener('change', function () {
        field.form.submit();
      });
    });

    var clearAmount = document.getElementById('clear-amount');
    var amount = document.getElementById('amount');
    if (clearAmount && amount) {
      clearAmount.addEventListener('click', function () {
        amount.value = '';
        amount.focus();
      });
    }

    var exactAmount = document.getElementById('exact-amount');
    if (exactAmount && amount) {
      exactAmount.addEventListener('click', function () {
        amount.value = exactAmount.dataset.amount;
        amount.focus();
      });
    }
  }

  // A second tap on a form that is still waiting for its answer would send a
  // second copy, and the server saves both: a payment taken twice, stock
  // received twice. The till's own forms are left alone, because a scanner
  // fires one after another on purpose and those are checked by the server.
  document.addEventListener('submit', function (event) {
    var form = event.target;
    var action = form.getAttribute('action') || '';
    if (form.method !== 'post' || action.indexOf('/till') === 0) return;
    if (form.dataset.sending) {
      event.preventDefault();
      return;
    }
    form.dataset.sending = '1';
    // A failed request must not leave the form dead until the page is reloaded.
    setTimeout(function () { delete form.dataset.sending; }, 10000);
  });
  window.addEventListener('pageshow', function () {
    document.querySelectorAll('form[data-sending]').forEach(function (form) {
      delete form.dataset.sending;
    });
  });

  // Product form: the units-per-pack field only means anything once a pack is chosen.
  var parentSelect = document.getElementById('parent-select');
  var unitsRow = document.getElementById('units-row');
  if (parentSelect && unitsRow) {
    var syncUnits = function () {
      unitsRow.hidden = parentSelect.value === '';
    };
    parentSelect.addEventListener('change', syncUnits);
    syncUnits();
  }
})();
