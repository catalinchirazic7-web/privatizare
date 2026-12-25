const INSTALL_VISIBLE_MS = 15_000;

// Păstrăm oferta de instalare până la o apăsare explicită. Jocul deschis
// din pictogramă folosește modul standalone din manifest.
export function bindMobileInstall(win, button, help) {
  if (!button || !help) return;
  const nav = win.navigator;
  const apple = /iPhone|iPad|iPod/.test(nav.userAgent) ||
    (nav.platform === 'MacIntel' && nav.maxTouchPoints > 1);
  if (!apple && !/Android/.test(nav.userAgent) && !nav.userAgentData?.mobile) return;
  const standalone = win.matchMedia('(display-mode: standalone), (display-mode: fullscreen), (display-mode: minimal-ui)');
  if (standalone.matches || nav.standalone) return;

  const steps = apple
    ? 'În Safari, apasă Partajați → Adăugați pe ecranul principal. Activează „Deschideți ca aplicație web” dacă apare.'
    : 'În meniul ⋮ al browserului, alege „Instalează aplicația” sau „Adaugă pe ecranul de pornire” → „Instalează”.';
  const launch = 'Deschide Privatizare din pictograma de pe ecranul principal pentru a juca fără bara browserului.';
  let pending = null;
  let installed = false;
  let helpTimer;

  function showHelp(message = '') {
    win.clearTimeout(helpTimer);
    help.textContent = message;
    help.hidden = !message;
    button.setAttribute('aria-expanded', String(!!message));
    if (message) helpTimer = win.setTimeout(() => showHelp(), INSTALL_VISIBLE_MS);
  }

  function markInstalled() {
    installed = true;
    pending = null;
    button.hidden = true;
    if (!standalone.matches) showHelp(launch);
  }

  standalone.addEventListener?.('change', () => {
    if (standalone.matches) {
      button.hidden = true;
      showHelp();
    }
  });
  win.addEventListener('appinstalled', markInstalled);
  win.addEventListener('beforeinstallprompt', event => {
    event.preventDefault();
    if (!installed) pending = event;
  });
  button.addEventListener('click', async () => {
    if (button.hidden || button.disabled) return;
    if (!pending) {
      showHelp(help.hidden ? steps + ' ' + launch : '');
      return;
    }
    // Chrome permite o singură utilizare a fiecărei oferte.
    const request = pending;
    pending = null;
    button.disabled = true;
    showHelp();
    try {
      await request.prompt();
      if ((await request.userChoice).outcome === 'accepted') markInstalled();
    } catch {
      if (!installed) showHelp(steps + ' ' + launch);
    } finally {
      button.disabled = false;
    }
  });

  // Cronometrul începe când apare meniul, după încărcarea catalogului.
  return () => {
    if (installed || standalone.matches) return;
    button.hidden = false;
    win.setTimeout(() => { button.hidden = true; }, INSTALL_VISIBLE_MS);
  };
}
