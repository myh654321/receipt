// 学校统一认证页自动登录；账号密码由侧边栏保存。依赖 lib.js。
(async () => {
  const { account, password } = await chrome.storage.local.get(['account', 'password']);
  if (!account || !password) return;
  for (let i = 0; i < 120; i++) {
    const proceed = document.querySelector('form#form button[name="continue"][type="submit"][value="继续"]');
    if (visible(proceed)) return proceed.click();
    const name = document.querySelector('#username');
    const pass = document.querySelector('input#password');
    if (visible(name) && visible(pass)) {
      if (Date.now() - Number(sessionStorage.getItem('receiptLogin') || 0) < 60000) return;
      sessionStorage.setItem('receiptLogin', Date.now());
      await sleep(500);
      setValue(name, account);
      setValue(pass, password);
      await sleep(500);
      const submit = all('button[type=submit],input[type=submit]', name.closest('form'));
      if (submit.length === 1) submit[0].click();
      return;
    }
    await sleep(500);
  }
})();
