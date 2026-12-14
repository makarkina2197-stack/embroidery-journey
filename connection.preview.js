const testAccessKey = 'journey-preview-access';
const journeyConnection = Object.freeze({
  endpoint: "https://script.google.com/macros/s/AKfycbxtAp4LYb0E3Y32Pr9xwCnuaXDkwxrKOuuZhQS1_zbEz5UaGIKN7E-7CAYLnaVaGxak/exec",
  mode: 'test',
  get ticket() { return sessionStorage.getItem(testAccessKey) || ''; },
});

document.addEventListener('DOMContentLoaded', () => {
  const panel = document.createElement('details');
  panel.className = 'panel';
  panel.open = !journeyConnection.ticket;
  panel.innerHTML = '<summary>Тестовый доступ</summary>' +
    '<form><label for="previewAccess">Ключ тестирования</label>' +
    '<input id="previewAccess" type="password" maxlength="32" autocomplete="off" required> ' +
    '<button type="submit">Применить ключ</button></form>' +
    '<button id="previewSignOut" type="button">Завершить тестовый сеанс</button>';
  document.querySelector('main').prepend(panel);
  const input = panel.querySelector('input');
  const signOut = panel.querySelector('#previewSignOut');
  signOut.hidden = !localStorage.getItem('journey-shell-server-v1-test-account');
  input.addEventListener('input', () => input.setCustomValidity(''));
  panel.querySelector('form').addEventListener('submit', event => {
    event.preventDefault();
    const key = input.value.trim().toUpperCase();
    if (!/^[0-9A-F]{32}$/.test(key)) {
      input.setCustomValidity('Введите 32 символа тестового ключа.');
      input.reportValidity();
      return;
    }
    sessionStorage.setItem(testAccessKey, key);
    location.reload();
  });
  signOut.addEventListener('click', () => {
    localStorage.removeItem('journey-shell-server-v1-test-account');
    localStorage.removeItem('journey-shell-server-v1-test');
    localStorage.removeItem('journey-shell-server-v1-test-account-registration');
    location.reload();
  });
});
