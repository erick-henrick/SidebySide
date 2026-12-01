const liveDelaySeconds = 3.2;
const minBufferSeconds = 1.25;
const driftToleranceSeconds = 0.4;
const recoveryDriftSeconds = 2;
const recoveryIntervalMs = 12000;

export function connectLiveCinema({ media, screen, poster, join, sound, status }) {
  let player;
  let started = false;
  let local = false;
  let retryAt = 0;
  let hasVideo = false;
  let clock;
  let nextClockRead = 0;
  let lastSeekAt = -Infinity;
  let lastSyncAt = -Infinity;
  const manifest = '/live/live.m3u8';

  media.autoplay = true;
  media.playsInline = true;
  media.muted = true;
  join.hidden = true;
  sound.hidden = false;

  function paintSound() {
    const silent = media.muted || media.volume === 0;
    media.dataset.audioBlocked = String(media.muted);
    media.dataset.viewerMuted = String(media.muted);
    const label = silent ? 'Ativar som' : 'Silenciar';
    sound.setAttribute('aria-label', label);
    sound.title = label;
    sound.querySelector('use')?.setAttribute('href', '/icons.svg#' + (silent ? 'mute' : 'volume'));
    media.dispatchEvent(new CustomEvent('cinema-audio-state'));
  }

  function updateScreen() {
    if (local) return;
    const visible = Boolean(hasVideo && media.videoWidth && media.readyState >= 2);
    screen.setAttribute('visible', visible);
    poster.setAttribute('visible', !visible);
    if (visible && status.textContent.startsWith('Conectando')) status.textContent = 'Você está assistindo à sessão.';
  }

  async function readClock(now) {
    nextClockRead = now + 5000;
    try {
      const response = await fetch('/live/clock', { cache: 'no-store', signal: AbortSignal.timeout(3000) });
      if (!response.ok) return;
      const { now: serverTime } = await response.json();
      if (!Number.isFinite(serverTime)) return;
      const receivedAt = performance.now();
      clock = { serverTime: serverTime + (receivedAt - now) / 2, receivedAt };
      nextClockRead = receivedAt + 45000;
    } catch {
      // Keep the last estimate until a fresh reading is available.
    }
  }

  function bufferedAhead(position) {
    const { buffered } = media;
    for (let i = 0; i < buffered.length; i++) {
      const end = buffered.end(i);
      if (position >= buffered.start(i) && position < end) return end - position;
    }
    return 0;
  }

  function startBufferedPlayback() {
    if (local || !started || !media.paused) return;
    if (player && bufferedAhead(media.currentTime) < minBufferSeconds) return;
    void media.play().catch(() => {});
  }

  function syncLiveTimeline() {
    if (!player || local || media.paused || media.seeking) return;
    const now = performance.now();
    if (now - lastSyncAt < 500) return;
    lastSyncAt = now;
    if (now >= nextClockRead) void readClock(now);
    const capturedAt = player.playingDate?.getTime();
    if (!clock || !Number.isFinite(capturedAt)) return;

    const delay = Math.max(liveDelaySeconds, player.targetLatency ?? 0);
    const target = clock.serverTime + (now - clock.receivedAt) - delay * 1000;
    const difference = (target - capturedAt) / 1000;
    media.dataset.liveDriftMs = String(Math.round(difference));
    if (media.readyState < HTMLMediaElement.HAVE_FUTURE_DATA ||
        bufferedAhead(media.currentTime) < minBufferSeconds) {
      media.playbackRate = 1;
      return;
    }

    const seekTo = media.currentTime + difference;
    if (difference > recoveryDriftSeconds && now - lastSeekAt >= recoveryIntervalMs &&
        bufferedAhead(seekTo) >= minBufferSeconds) {
      lastSeekAt = now;
      media.playbackRate = 1;
      media.currentTime = seekTo;
      return;
    }

    const driftOutsideTolerance = Math.max(0, Math.abs(difference) - driftToleranceSeconds);
    media.playbackRate = 1 + Math.sign(difference) * Math.min(0.02, driftOutsideTolerance * 0.025);
  }

  function ensureConnected() {
    if (started || local || Date.now() < retryAt) return;
    if (window.Hls?.isSupported()) {
      media.autoplay = false;
      player = new Hls({
        liveSyncDuration: liveDelaySeconds,
        liveSyncMode: 'buffered',
        maxLiveSyncPlaybackRate: 1,
      });
      player.on(Hls.Events.BUFFER_APPENDED, startBufferedPlayback);
      player.on(Hls.Events.ERROR, (_event, error) => {
        if (!error.fatal) return;
        player.destroy();
        player = undefined;
        media.playbackRate = 1;
        started = false;
        retryAt = Date.now() + 3000;
        status.textContent = 'Transmissão indisponível. Tentando reconectar…';
      });
      player.loadSource(manifest);
      player.attachMedia(media);
    } else if (media.canPlayType('application/vnd.apple.mpegurl')) {
      media.src = manifest;
    } else {
      status.textContent = 'Este navegador não consegue reproduzir a transmissão.';
      return;
    }
    started = true;
    status.textContent = 'Conectando à transmissão…';
  }

  function activateSound() {
    if (!local && started) void media.play().catch(() => {});
  }

  sound.addEventListener('click', () => {
    if (media.volume === 0) {
      media.volume = 1;
      media.muted = false;
    } else {
      media.muted = !media.muted;
    }
    activateSound();
  });
  media.addEventListener('volumechange', paintSound);
  media.addEventListener('playing', updateScreen);
  media.addEventListener('waiting', () => {
    if (player && !local) media.playbackRate = 1;
  });
  media.addEventListener('timeupdate', syncLiveTimeline);
  media.addEventListener('loadeddata', () => {
    startBufferedPlayback();
    updateScreen();
  });
  window.addEventListener('cinema-session-state', event => {
    hasVideo = Boolean(event.detail.playback?.videoId);
    if (hasVideo) ensureConnected();
    updateScreen();
  });
  document.querySelector('#video-file').addEventListener('change', event => {
    if (!event.target.files[0]) return;
    local = true;
    media.playbackRate = 1;
    player?.destroy();
  }, { capture: true });
  window.addEventListener('pagehide', event => {
    if (!event.persisted) player?.destroy();
  });
  paintSound();
  return { ensureConnected, activateSound, isConnected: () => started && media.readyState >= 2 && !local };
}
