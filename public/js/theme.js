// Runs before first paint so the saved theme never flashes the wrong colours.
(function () {
  var media = matchMedia('(prefers-color-scheme: dark)');
  function apply(choice) {
    var dark = choice === 'dark' || (choice !== 'light' && media.matches);
    document.documentElement.dataset.theme = dark ? 'dark' : 'light';
    var m = document.querySelector('meta[name=theme-color]');
    if (m) m.content = dark ? '#101715' : '#F4F5F0';
  }
  function saved() { try { return localStorage.getItem('deylo-theme') || 'light'; } catch (e) { return 'light'; } }
  window.deyloTheme = {
    get: saved,
    set: function (c) { try { localStorage.setItem('deylo-theme', c); } catch (e) {} apply(c); },
  };
  media.addEventListener('change', function () { apply(saved()); });
  // The opening is always ivory, whatever theme comes after it.
  var opening = false;
  try { opening = sessionStorage.getItem('deylo-intro') !== '1'; } catch (e) {}
  apply(opening ? 'light' : saved());
})();
