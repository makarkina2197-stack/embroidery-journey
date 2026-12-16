const journeyStart = Date.parse('2027-01-02T00:00:00+03:00');
let journeyOpen = false;
let launchCheckRunning = false;
let launchTimer;

function showJourneyWaiting() {
  document.getElementById('status').hidden = true;
  document.getElementById('navigation').hidden = true;
  document.getElementById('view').innerHTML = `
    <section class="panel welcome">
      <div class="ornament" aria-hidden="true">✧ ─── ✧ ─── ✧</div>
      <h2>Путешествие скоро начнётся</h2>
      <p>Старт 2 января 2027 года в 00:00 по Москве.</p>
      <p>После старта присоединиться можно в любой день.</p>
    </section>`;
}

async function checkJourneyOpening() {
  if (journeyOpen || launchCheckRunning) return;
  launchCheckRunning = true;
  clearTimeout(launchTimer);
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 10000);
  let nextCheck = 30000;
  try {
    const response = await fetch(journeyConnection.endpoint, {
      credentials: 'omit', cache: 'no-store', signal: controller.signal,
    });
    if (!response.ok) throw new Error('Journey status unavailable');
    const status = await response.json();
    if (status.service !== 'journey' || status.startsAt !== journeyStart ||
        !Number.isFinite(status.serverTime)) throw new Error('Invalid journey status');
    clockOffset = status.serverTime - Date.now();
    const remaining = status.startsAt - status.serverTime;
    if (status.open && remaining <= 0) {
      journeyOpen = true;
      render();
      startSync();
    } else {
      nextCheck = remaining > 0 ? Math.min(remaining + 100, 60000) : 15000;
    }
  } catch {
    // Registration stays closed until the server confirms the opening.
  } finally {
    clearTimeout(timeout);
    launchCheckRunning = false;
    if (!journeyOpen) launchTimer = setTimeout(checkJourneyOpening, nextCheck);
  }
}

function initializeJourney() {
  render();
  checkJourneyOpening();
  window.addEventListener('focus', checkJourneyOpening);
  window.addEventListener('online', checkJourneyOpening);
}
