/* Qibla Finder — GPS + Smartphone Compass (iOS Safari & Android Chrome)
 * Uses great-circle initial bearing to the Kaaba (21.422487°N, 39.826206°E)
 * and live magnetometer/orientation sensors with smooth unwrapped rotation.
 */
(() => {
  const KAABA_LAT = 21.422487;
  const KAABA_LON = 39.826206;
  const LOC_KEY = "qm.qibla.loc.v1";
  const DEG = Math.PI / 180;
  const RAD = 180 / Math.PI;
  const ALIGN_TOLERANCE = 5; // degrees either side of exact Qibla

  const PRESET_CITIES = [
    { name: "London, UK", lat: 51.5074, lon: -0.1278 },
    { name: "New York, USA", lat: 40.7128, lon: -74.0060 },
    { name: "Toronto, Canada", lat: 43.6532, lon: -79.3832 },
    { name: "Rabwah, Pakistan", lat: 31.7519, lon: 72.9154 },
    { name: "Qadian, India", lat: 31.8206, lon: 75.3679 },
    { name: "Islamabad, Pakistan", lat: 33.6844, lon: 73.0479 },
    { name: "Dubai, UAE", lat: 25.2048, lon: 55.2708 },
    { name: "Sydney, Australia", lat: -33.8688, lon: 151.2093 },
    { name: "Tokyo, Japan", lat: 35.6762, lon: 139.6503 },
  ];

  // Great-circle initial bearing from (lat, lon) to Kaaba in degrees [0, 360)
  function computeQiblaBearing(lat, lon) {
    const phi1 = lat * DEG;
    const phi2 = KAABA_LAT * DEG;
    const dLon = (KAABA_LON - lon) * DEG;
    const y = Math.sin(dLon) * Math.cos(phi2);
    const x = Math.cos(phi1) * Math.sin(phi2) - Math.sin(phi1) * Math.cos(phi2) * Math.cos(dLon);
    return ((Math.atan2(y, x) * RAD) + 360) % 360;
  }

  // Haversine great-circle distance in kilometres
  function computeDistanceKm(lat, lon) {
    const R = 6371.0088;
    const dLat = (KAABA_LAT - lat) * DEG;
    const dLon = (KAABA_LON - lon) * DEG;
    const a =
      Math.sin(dLat / 2) ** 2 +
      Math.cos(lat * DEG) * Math.cos(KAABA_LAT * DEG) * Math.sin(dLon / 2) ** 2;
    return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  }

  function cardinal16(deg) {
    const dirs = ["N", "NNE", "NE", "ENE", "E", "ESE", "SE", "SSE", "S", "SSW", "SW", "WSW", "W", "WNW", "NW", "NNW"];
    return dirs[Math.round((((deg % 360) + 360) % 360) / 22.5) % 16];
  }

  function formatCoord(val, pos, neg) {
    const hem = val >= 0 ? pos : neg;
    return `${Math.abs(val).toFixed(4)}° ${hem}`;
  }

  function getScreenAngle() {
    if (screen.orientation && typeof screen.orientation.angle === "number") {
      return screen.orientation.angle;
    }
    if (typeof window.orientation === "number") {
      return window.orientation;
    }
    return 0;
  }

  function loadSavedLocation() {
    try {
      const raw = localStorage.getItem(LOC_KEY);
      if (!raw) return null;
      const d = JSON.parse(raw);
      if (typeof d.lat === "number" && typeof d.lon === "number") return d;
    } catch {}
    return null;
  }

  function saveLocation(loc) {
    try {
      localStorage.setItem(LOC_KEY, JSON.stringify(loc));
    } catch {}
  }

  // Build ornate Islamic Astrolabe / Rub el Hizb SVG compass rose
  function buildCompassSvg() {
    const CX = 180;
    const CY = 180;

    // 1. Degree ticks (every 2.5° fine, 5° minor, 15° med, 30° major)
    const ticks = [];
    for (let deg = 0; deg < 360; deg += 5) {
      const major = deg % 30 === 0;
      const med = deg % 15 === 0 && !major;
      const r1 = 152;
      const r2 = major ? 139 : med ? 144 : 147.5;
      const rad = (deg - 90) * DEG;
      const x1 = (CX + r1 * Math.cos(rad)).toFixed(2);
      const y1 = (CY + r1 * Math.sin(rad)).toFixed(2);
      const x2 = (CX + r2 * Math.cos(rad)).toFixed(2);
      const y2 = (CY + r2 * Math.sin(rad)).toFixed(2);
      const cls = major ? "q-tick-major" : med ? "q-tick-med" : "q-tick-minor";
      ticks.push(`<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" class="${cls}" />`);
    }

    // 2. Engraved degree numerals every 30° (skipping 0, 90, 180, 270 where N/E/S/W sit)
    const degNums = [];
    for (let deg = 0; deg < 360; deg += 30) {
      if (deg % 90 === 0) continue;
      const rad = (deg - 90) * DEG;
      const r = 128;
      const x = (CX + r * Math.cos(rad)).toFixed(2);
      const y = (CY + r * Math.sin(rad)).toFixed(2);
      degNums.push(
        `<text x="${x}" y="${y}" class="q-deg-num" text-anchor="middle" dominant-baseline="central" transform="rotate(${deg} ${x} ${y})">${deg}</text>`
      );
    }

    // 3. Decorative 8-point & 16-ray compass rose star (Rub el Hizb inspired)
    const starPoints = (outerR, innerR, count, offsetDeg = 0) => {
      const pts = [];
      for (let i = 0; i < count * 2; i++) {
        const r = i % 2 === 0 ? outerR : innerR;
        const a = (i * (180 / count) + offsetDeg - 90) * DEG;
        pts.push(`${(CX + r * Math.cos(a)).toFixed(2)},${(CY + r * Math.sin(a)).toFixed(2)}`);
      }
      return pts.join(" ");
    };

    // Two interlocking rotated squares for the Rub el Hizb (۞) filigree
    const sqSize = 112;
    const sqHalf = sqSize / 2;

    // 4. Beaded filigree dots around inner ring
    const beads = [];
    for (let deg = 0; deg < 360; deg += 15) {
      const rad = (deg - 90) * DEG;
      const r = 93;
      const x = (CX + r * Math.cos(rad)).toFixed(2);
      const y = (CY + r * Math.sin(rad)).toFixed(2);
      beads.push(`<circle cx="${x}" cy="${y}" r="${deg % 45 === 0 ? 1.8 : 1.0}" class="q-bead" />`);
    }

    // 5. Cardinal & intercardinal labels
    const cardinals = [
      { label: "N", deg: 0, cls: "q-card-n", r: 121 },
      { label: "NE", deg: 45, cls: "q-card-sub", r: 112 },
      { label: "E", deg: 90, cls: "q-card-main", r: 121 },
      { label: "SE", deg: 135, cls: "q-card-sub", r: 112 },
      { label: "S", deg: 180, cls: "q-card-main", r: 121 },
      { label: "SW", deg: 225, cls: "q-card-sub", r: 112 },
      { label: "W", deg: 270, cls: "q-card-main", r: 121 },
      { label: "NW", deg: 315, cls: "q-card-sub", r: 112 },
    ];
    const labels = cardinals.map(({ label, deg, cls, r }) => {
      const rad = (deg - 90) * DEG;
      const x = (CX + r * Math.cos(rad)).toFixed(2);
      const y = (CY + r * Math.sin(rad)).toFixed(2);
      return `<text x="${x}" y="${y}" class="${cls}" text-anchor="middle" dominant-baseline="central" transform="rotate(${deg} ${x} ${y})">${label}</text>`;
    });

    return `
      <svg class="qibla-svg" viewBox="0 0 360 360" role="img" aria-label="Qibla compass">
        <defs>
          <!-- Metallic brushed brass / gold bezel gradient -->
          <linearGradient id="q-brass-outer" x1="15%" y1="10%" x2="85%" y2="90%">
            <stop offset="0%" stop-color="#f3d89b" />
            <stop offset="32%" stop-color="#c99346" />
            <stop offset="65%" stop-color="#8b5d22" />
            <stop offset="100%" stop-color="#e4be73" />
          </linearGradient>

          <linearGradient id="q-brass-inner" x1="85%" y1="10%" x2="15%" y2="90%">
            <stop offset="0%" stop-color="#e8c882" />
            <stop offset="50%" stop-color="#9e6d2c" />
            <stop offset="100%" stop-color="#f0d598" />
          </linearGradient>

          <!-- Emerald aligned bezel gradient -->
          <linearGradient id="q-emerald-bezel" x1="15%" y1="10%" x2="85%" y2="90%">
            <stop offset="0%" stop-color="#9be0aa" />
            <stop offset="45%" stop-color="#3f9a5b" />
            <stop offset="100%" stop-color="#216a39" />
          </linearGradient>

          <!-- Dial face depth gradient -->
          <radialGradient id="q-face-grad" cx="50%" cy="42%" r="58%">
            <stop offset="0%" stop-color="var(--surface)" />
            <stop offset="72%" stop-color="var(--band)" />
            <stop offset="100%" stop-color="var(--surface-2)" />
          </radialGradient>

          <!-- Luminous Qibla sector beam -->
          <linearGradient id="q-beam-grad" x1="0%" y1="100%" x2="0%" y2="0%">
            <stop offset="0%" stop-color="var(--gold)" stop-opacity="0.02" />
            <stop offset="55%" stop-color="var(--gold)" stop-opacity="0.16" />
            <stop offset="100%" stop-color="var(--gold)" stop-opacity="0.34" />
          </linearGradient>

          <linearGradient id="q-beam-aligned" x1="0%" y1="100%" x2="0%" y2="0%">
            <stop offset="0%" stop-color="var(--green)" stop-opacity="0.03" />
            <stop offset="55%" stop-color="var(--green)" stop-opacity="0.22" />
            <stop offset="100%" stop-color="var(--green)" stop-opacity="0.45" />
          </linearGradient>

          <!-- Two-tone faceted needle gradients -->
          <linearGradient id="q-needle-light" x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stop-color="#fae4a8" />
            <stop offset="100%" stop-color="#d2963e" />
          </linearGradient>
          <linearGradient id="q-needle-dark" x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stop-color="#b47928" />
            <stop offset="100%" stop-color="#7a4e15" />
          </linearGradient>

          <!-- Soft drop shadow for Kaaba medallion & needle -->
          <filter id="q-shadow" x="-25%" y="-25%" width="150%" height="150%">
            <feDropShadow dx="0" dy="2" stdDeviation="2.4" flood-color="#000" flood-opacity="0.28" />
          </filter>
        </defs>

        <!-- Outer ornate metallic bezel -->
        <circle cx="180" cy="180" r="168" class="q-bezel-outer" />
        <circle cx="180" cy="180" r="161" class="q-bezel-ring" />
        <circle cx="180" cy="180" r="156" fill="url(#q-face-grad)" class="q-face" />

        <!-- Fixed 12-o'clock crown & alignment marker -->
        <g class="q-crown">
          <polygon id="q-top-marker" points="180,3 171,19 180,15 189,19" class="q-top-marker" />
          <line x1="180" y1="17" x2="180" y2="30" class="q-top-line" />
        </g>

        <!-- Rotating compass dial (rotates by -heading so N always points North) -->
        <g id="q-dial" transform="rotate(0 180 180)">
          <!-- Fine outer chapter ring -->
          <circle cx="180" cy="180" r="138" class="q-chapter-ring" />
          ${ticks.join("")}
          ${degNums.join("")}

          <!-- Sacred Islamic geometric watermark (Rub el Hizb ۞ + 8-point star) -->
          <g class="q-geometry">
            <rect x="${CX - sqHalf}" y="${CY - sqHalf}" width="${sqSize}" height="${sqSize}" class="q-rub-sq" />
            <rect x="${CX - sqHalf}" y="${CY - sqHalf}" width="${sqSize}" height="${sqSize}" transform="rotate(45 180 180)" class="q-rub-sq" />
            <polygon points="${starPoints(102, 42, 8, 22.5)}" class="q-star-back" />
            <polygon points="${starPoints(106, 36, 4, 0)}" class="q-star-main" />
            <polygon points="${starPoints(88, 30, 4, 45)}" class="q-star-inter" />
          </g>

          <!-- Concentric filigree rings & beads -->
          <circle cx="180" cy="180" r="102" class="q-inner-ring" />
          <circle cx="180" cy="180" r="93" class="q-inner-ring-soft" />
          ${beads.join("")}
          <circle cx="180" cy="180" r="56" class="q-inner-ring-soft" />

          <!-- Subtle North diamond indicator -->
          <polygon points="180,36 176.5,43 180,46.5 183.5,43" class="q-north-gem" />

          ${labels.join("")}

          <!-- Qibla pointer group (rotated to qiblaBearing on the dial) -->
          <g id="q-qibla-group" transform="rotate(0 180 180)" opacity="0.25">
            <!-- Luminous Qibla light cone -->
            <path d="M 180 180 L 146 34 A 150 150 0 0 1 214 34 Z" class="q-qibla-beam" />

            <!-- Faceted two-tone watch-hand needle + counterweight tail -->
            <g filter="url(#q-shadow)">
              <!-- Left sunlit facet -->
              <polygon points="180,58 173,180 180,168" class="q-needle-l" />
              <!-- Right shaded facet -->
              <polygon points="180,58 187,180 180,168" class="q-needle-r" />
              <!-- Slender tail + crescent ring counterweight -->
              <line x1="180" y1="180" x2="180" y2="234" class="q-needle-tail" />
              <circle cx="180" cy="240" r="5.5" class="q-needle-tail-ring" />
            </g>

            <!-- Detailed Kaaba medallion at Qibla bearing -->
            <g transform="translate(180, 50)" filter="url(#q-shadow)">
              <circle cx="0" cy="0" r="19" class="q-kaaba-glow" />
              <circle cx="0" cy="0" r="15.5" class="q-kaaba-halo" />
              <!-- Kaaba black stone body with subtle 3D roof & golden Kiswah band -->
              <rect x="-8.5" y="-8.5" width="17" height="17" rx="2.2" class="q-kaaba-box" />
              <rect x="-8.5" y="-4.5" width="17" height="3.2" class="q-kaaba-band" />
              <!-- Golden Kaaba door & fine trim -->
              <rect x="1.8" y="0.8" width="3.2" height="5.4" rx="0.6" class="q-kaaba-door" />
              <line x1="-6" y1="-6.6" x2="6" y2="-6.6" class="q-kaaba-highlight" />
            </g>
          </g>
        </g>

        <!-- Fixed crystal center hub & spirit-level bubble -->
        <circle cx="180" cy="180" r="22" class="q-level-outer" />
        <circle cx="180" cy="180" r="18" class="q-level-ring" />
        <line x1="168" y1="180" x2="192" y2="180" class="q-crosshair" />
        <line x1="180" y1="168" x2="180" y2="192" class="q-crosshair" />
        <circle id="q-level-dot" cx="180" cy="180" r="5.5" class="q-level-dot" />
        <circle cx="180" cy="180" r="3" class="q-center-pin" />
      </svg>
    `;
  }

  let activeCleanup = null;
  let compassPermGranted = false;
  let compassPermPromise = null;

  // Call synchronously inside a user tap (e.g. clicking the topbar "Qibla" button)
  // so iOS Safari accepts the gesture and starts the compass immediately.
  function requestPermissionFromGesture() {
    if (compassPermGranted) return Promise.resolve("granted");
    if (typeof DeviceOrientationEvent === "undefined") return Promise.resolve("unsupported");
    if (typeof DeviceOrientationEvent.requestPermission !== "function") {
      compassPermGranted = true;
      return Promise.resolve("granted");
    }
    try {
      const p = DeviceOrientationEvent.requestPermission().then((res) => {
        if (res === "granted") compassPermGranted = true;
        return res;
      }).catch(() => "error");
      compassPermPromise = p;
      return p;
    } catch {
      return Promise.resolve("error");
    }
  }

  function unmount() {
    if (activeCleanup) {
      activeCleanup();
      activeCleanup = null;
    }
  }

  function mount(view) {
    unmount();

    const state = {
      loc: loadSavedLocation(), // { lat, lon, accuracy, source, label }
      qibla: null,
      distanceKm: null,
      heading: null,          // raw compass heading [0, 360)
      smoothHeading: null,    // continuous unwrapped heading for smooth rotation
      compassAccuracy: null,  // iOS webkitCompassAccuracy (degrees)
      compassActive: false,
      compassUnsupported: false,
      compassDenied: false,
      tiltBeta: 0,
      tiltGamma: 0,
      aligned: false,
      wasAligned: false,
      orientationMode: null,  // "ios" | "absolute" | "relative"
      rafId: null,
      sensorTimer: null,
      gpsWatchId: null,
    };

    if (state.loc) {
      state.qibla = computeQiblaBearing(state.loc.lat, state.loc.lon);
      state.distanceKm = computeDistanceKm(state.loc.lat, state.loc.lon);
    }

    view.innerHTML = "";

    const crumb = document.createElement("a");
    crumb.className = "crumb";
    crumb.href = "#/";
    crumb.textContent = "← Quran";
    view.append(crumb);

    const wrap = document.createElement("div");
    wrap.className = "qibla-page";
    wrap.innerHTML = `
      <div class="qibla-head">
        <div class="qibla-title-row">
          <h1 class="qibla-title">Qibla Finder</h1>
          <span class="qibla-ar">القِبْلَة</span>
        </div>
        <p class="qibla-sub">Point the top of your phone toward the Kaaba using GPS and the built-in compass.</p>
      </div>

      <div id="q-guidance" class="qibla-guidance">Tap <b>Enable Compass &amp; GPS</b> below to start</div>

      <div id="q-compass-wrap" class="qibla-compass-wrap">
        ${buildCompassSvg()}
      </div>

      <div id="q-warn" class="qibla-warn hidden"></div>

      <div class="qibla-actions">
        <button id="q-enable-btn" class="btn qibla-primary-btn">🧭 Enable Compass &amp; GPS</button>
        <button id="q-gps-btn" class="btn btn-ghost">◎ Refresh GPS</button>
        <button id="q-manual-toggle" class="btn btn-ghost">✎ Set location</button>
      </div>

      <div id="q-manual-panel" class="qibla-manual hidden">
        <div class="qibla-manual-row">
          <label>Quick city
            <select id="q-city-select">
              <option value="">Choose a city…</option>
              ${PRESET_CITIES.map((c, i) => `<option value="${i}">${c.name}</option>`).join("")}
            </select>
          </label>
        </div>
        <div class="qibla-manual-coords">
          <label>Latitude
            <input id="q-lat-in" type="number" step="any" min="-90" max="90" placeholder="e.g. 51.5074" />
          </label>
          <label>Longitude
            <input id="q-lon-in" type="number" step="any" min="-180" max="180" placeholder="e.g. -0.1278" />
          </label>
          <button id="q-apply-manual" class="btn">Apply</button>
        </div>
      </div>

      <div class="qibla-stats">
        <div class="q-stat">
          <span class="q-stat-label">Qibla Bearing</span>
          <span id="q-stat-bearing" class="q-stat-val">—</span>
        </div>
        <div class="q-stat">
          <span class="q-stat-label">Phone Heading</span>
          <span id="q-stat-heading" class="q-stat-val">—</span>
        </div>
        <div class="q-stat">
          <span class="q-stat-label">Distance to Kaaba</span>
          <span id="q-stat-dist" class="q-stat-val">—</span>
        </div>
        <div class="q-stat">
          <span class="q-stat-label">Location</span>
          <span id="q-stat-loc" class="q-stat-val q-stat-small">Not set</span>
        </div>
      </div>

      <div class="qibla-tips">
        <b>For best accuracy:</b> Hold your phone flat and level, away from magnetic cases or metal surfaces.
        If the compass drifts, wave your phone gently in a figure-8 motion to recalibrate.
      </div>
    `;
    view.append(wrap);

    const dialEl = wrap.querySelector("#q-dial");
    const qiblaGroupEl = wrap.querySelector("#q-qibla-group");
    const compassWrapEl = wrap.querySelector("#q-compass-wrap");
    const levelDotEl = wrap.querySelector("#q-level-dot");
    const guidanceEl = wrap.querySelector("#q-guidance");
    const warnEl = wrap.querySelector("#q-warn");
    const enableBtn = wrap.querySelector("#q-enable-btn");
    const gpsBtn = wrap.querySelector("#q-gps-btn");
    const manualToggle = wrap.querySelector("#q-manual-toggle");
    const manualPanel = wrap.querySelector("#q-manual-panel");
    const citySelect = wrap.querySelector("#q-city-select");
    const latInput = wrap.querySelector("#q-lat-in");
    const lonInput = wrap.querySelector("#q-lon-in");
    const applyManualBtn = wrap.querySelector("#q-apply-manual");
    const statBearing = wrap.querySelector("#q-stat-bearing");
    const statHeading = wrap.querySelector("#q-stat-heading");
    const statDist = wrap.querySelector("#q-stat-dist");
    const statLoc = wrap.querySelector("#q-stat-loc");

    function showWarn(msg) {
      if (!msg) {
        warnEl.classList.add("hidden");
        warnEl.textContent = "";
      } else {
        warnEl.textContent = msg;
        warnEl.classList.remove("hidden");
      }
    }

    function updateStaticReadouts() {
      if (state.loc && state.qibla != null) {
        qiblaGroupEl.setAttribute("transform", `rotate(${state.qibla.toFixed(2)} 180 180)`);
        qiblaGroupEl.setAttribute("opacity", "1");

        const km = Math.round(state.distanceKm);
        const mi = Math.round(state.distanceKm * 0.621371);
        statBearing.textContent = `${state.qibla.toFixed(1)}° ${cardinal16(state.qibla)}`;
        statDist.textContent = km < 1 ? `${Math.round(state.distanceKm * 1000)} m` : `${km.toLocaleString()} km (${mi.toLocaleString()} mi)`;

        const coordText = `${formatCoord(state.loc.lat, "N", "S")}, ${formatCoord(state.loc.lon, "E", "W")}`;
        if (state.loc.label) {
          statLoc.textContent = `${state.loc.label} (${coordText})`;
        } else if (state.loc.accuracy) {
          statLoc.textContent = `${coordText} · ±${Math.round(state.loc.accuracy)} m`;
        } else {
          statLoc.textContent = coordText;
        }
        latInput.value = state.loc.lat.toFixed(5);
        lonInput.value = state.loc.lon.toFixed(5);
      } else {
        qiblaGroupEl.setAttribute("opacity", "0.25");
        statBearing.textContent = "—";
        statDist.textContent = "—";
        statLoc.textContent = "Not set";
      }
      updateGuidance();
    }

    function updateGuidance() {
      if (!state.loc) {
        guidanceEl.className = "qibla-guidance";
        guidanceEl.innerHTML = "Tap <b>Enable Compass &amp; GPS</b> to locate your position and Qibla direction";
        compassWrapEl.classList.remove("aligned");
        return;
      }

      if (state.distanceKm != null && state.distanceKm < 0.05) {
        guidanceEl.className = "qibla-guidance aligned";
        guidanceEl.textContent = "✓ You are at the Kaaba!";
        compassWrapEl.classList.add("aligned");
        return;
      }

      if (state.heading == null) {
        guidanceEl.className = "qibla-guidance";
        compassWrapEl.classList.remove("aligned");
        if (state.compassUnsupported) {
          guidanceEl.innerHTML = `Qibla is <b>${state.qibla.toFixed(1)}° ${cardinal16(state.qibla)}</b> from True North`;
        } else if (state.compassDenied) {
          guidanceEl.innerHTML = `Qibla is <b>${state.qibla.toFixed(1)}° ${cardinal16(state.qibla)}</b> · Compass permission denied`;
        } else {
          guidanceEl.innerHTML = `Qibla is <b>${state.qibla.toFixed(1)}° ${cardinal16(state.qibla)}</b> · Tap <b>Enable Compass &amp; GPS</b> for live pointing`;
        }
        return;
      }

      const normHeading = ((state.heading % 360) + 360) % 360;
      const delta = ((state.qibla - normHeading + 540) % 360) - 180; // -180..+180
      const absDelta = Math.abs(delta);
      state.aligned = absDelta <= ALIGN_TOLERANCE;

      if (state.aligned) {
        guidanceEl.className = "qibla-guidance aligned";
        guidanceEl.textContent = "✓ Facing Qibla";
        compassWrapEl.classList.add("aligned");
        if (!state.wasAligned && navigator.vibrate) {
          try { navigator.vibrate(30); } catch {}
        }
      } else {
        guidanceEl.className = "qibla-guidance";
        compassWrapEl.classList.remove("aligned");
        const degText = `${Math.round(absDelta)}°`;
        guidanceEl.textContent = delta > 0 ? `Turn right ${degText} →` : `← Turn left ${degText}`;
      }
      state.wasAligned = state.aligned;
    }

    function setLocation(lat, lon, accuracy = null, label = null) {
      state.loc = { lat, lon, accuracy, label };
      state.qibla = computeQiblaBearing(lat, lon);
      state.distanceKm = computeDistanceKm(lat, lon);
      saveLocation(state.loc);
      updateStaticReadouts();
    }

    function requestGPS(silent = false) {
      if (!("geolocation" in navigator)) {
        if (!silent) showWarn("Geolocation is not supported in this browser. Use 'Set location' to enter your coordinates.");
        return;
      }
      gpsBtn.disabled = true;
      gpsBtn.textContent = "◎ Locating…";
      navigator.geolocation.getCurrentPosition(
        (pos) => {
          gpsBtn.disabled = false;
          gpsBtn.textContent = "◎ Refresh GPS";
          setLocation(pos.coords.latitude, pos.coords.longitude, pos.coords.accuracy, null);
          if (!state.compassUnsupported && !state.compassDenied) showWarn("");
        },
        (err) => {
          gpsBtn.disabled = false;
          gpsBtn.textContent = "◎ Refresh GPS";
          if (silent && state.loc) return;
          const msgs = {
            1: "Location permission was denied. Enable Location access in your browser/Settings, or use 'Set location' below.",
            2: "Could not determine your GPS position. Try moving near a window or use 'Set location'.",
            3: "GPS timed out. Tap 'Refresh GPS' to try again, or use 'Set location'.",
          };
          showWarn(msgs[err.code] || "Could not get GPS location.");
        },
        { enableHighAccuracy: true, timeout: 12000, maximumAge: 60000 }
      );
    }

    function onOrientation(ev) {
      let heading = null;

      // 1. iOS Safari / iPhone PWA provides true/magnetic heading directly
      if (typeof ev.webkitCompassHeading === "number" && !Number.isNaN(ev.webkitCompassHeading)) {
        heading = (ev.webkitCompassHeading + getScreenAngle() + 360) % 360;
        state.orientationMode = "ios";
        if (typeof ev.webkitCompassAccuracy === "number") {
          state.compassAccuracy = ev.webkitCompassAccuracy;
        }
      } else if (typeof ev.alpha === "number" && ev.alpha !== null) {
        // 2. Android Chrome: prefer absolute orientation
        if (ev.type === "deviceorientationabsolute" || ev.absolute === true) {
          state.orientationMode = "absolute";
          heading = (360 - ev.alpha + getScreenAngle()) % 360;
        } else if (state.orientationMode !== "absolute" && state.orientationMode !== "ios") {
          state.orientationMode = "relative";
          heading = (360 - ev.alpha + getScreenAngle()) % 360;
        }
      }

      if (typeof ev.beta === "number") state.tiltBeta = ev.beta;
      if (typeof ev.gamma === "number") state.tiltGamma = ev.gamma;

      if (heading != null) {
        state.heading = heading;
        if (state.smoothHeading == null) state.smoothHeading = heading;
        if (!state.compassActive) {
          state.compassActive = true;
          compassPermGranted = true;
          state.compassUnsupported = false;
          if (state.sensorTimer) { clearTimeout(state.sensorTimer); state.sensorTimer = null; }
          enableBtn.classList.add("hidden");
        }
      }
    }

    function startCompassListeners() {
      window.addEventListener("deviceorientationabsolute", onOrientation, true);
      window.addEventListener("deviceorientation", onOrientation, true);

      if (state.sensorTimer) clearTimeout(state.sensorTimer);
      state.sensorTimer = setTimeout(() => {
        if (!state.compassActive) {
          state.compassUnsupported = true;
          showWarn("Live compass sensor not detected on this device (common on desktops). Align N on the dial with North to find Qibla.");
          updateGuidance();
        }
      }, 2200);
    }

    async function enableCompassAndGPS() {
      // Request GPS in parallel (safe inside user gesture)
      requestGPS();

      if (typeof DeviceOrientationEvent === "undefined") {
        state.compassUnsupported = true;
        showWarn("This browser does not support compass orientation sensors. Align N with North using the bearing below.");
        updateGuidance();
        return;
      }

      // iOS 13+ requires explicit permission inside a user tap handler
      if (typeof DeviceOrientationEvent.requestPermission === "function") {
        try {
          const res = await DeviceOrientationEvent.requestPermission();
          if (res === "granted") {
            compassPermGranted = true;
            state.compassDenied = false;
            showWarn("");
            startCompassListeners();
          } else {
            state.compassDenied = true;
            showWarn("Compass permission was denied. Re-open the app or allow Motion & Orientation access in iOS Safari settings.");
            updateGuidance();
          }
        } catch (e) {
          state.compassDenied = true;
          showWarn("Could not enable compass sensor: " + (e.message || "permission error"));
          updateGuidance();
        }
      } else {
        // Android Chrome & other browsers
        compassPermGranted = true;
        startCompassListeners();
      }
    }

    function renderLoop() {
      if (state.heading != null) {
        if (state.smoothHeading == null) state.smoothHeading = state.heading;
        const diff = ((state.heading - state.smoothHeading + 540) % 360) - 180;
        state.smoothHeading += diff * 0.2;

        const displayHeading = ((state.smoothHeading % 360) + 360) % 360;
        dialEl.setAttribute("transform", `rotate(${(-state.smoothHeading).toFixed(2)} 180 180)`);
        statHeading.textContent = `${Math.round(displayHeading)}° ${cardinal16(displayHeading)}`;

        // Update center spirit-level bubble from phone tilt
        const dx = Math.max(-13, Math.min(13, (state.tiltGamma || 0) * 0.35));
        const dy = Math.max(-13, Math.min(13, (state.tiltBeta || 0) * 0.35));
        levelDotEl.setAttribute("cx", (180 + dx).toFixed(1));
        levelDotEl.setAttribute("cy", (180 + dy).toFixed(1));
        levelDotEl.classList.toggle("level", Math.hypot(state.tiltBeta || 0, state.tiltGamma || 0) < 12);

        // Warn if phone is held too steeply or iOS accuracy is poor
        const tooTilted = Math.abs(state.tiltBeta || 0) > 55 || Math.abs(state.tiltGamma || 0) > 55;
        if (state.compassAccuracy != null && (state.compassAccuracy < 0 || state.compassAccuracy > 25)) {
          showWarn("Compass accuracy is low — move your phone in a figure-8 to calibrate.");
        } else if (tooTilted) {
          showWarn("Hold your phone flatter for the most accurate compass reading.");
        } else if (state.orientationMode === "relative") {
          showWarn("Using relative orientation sensor — accuracy may vary on this device.");
        } else if (warnEl.textContent && !state.compassDenied && !state.compassUnsupported) {
          showWarn("");
        }

        updateGuidance();
      }
      state.rafId = requestAnimationFrame(renderLoop);
    }

    // Wire buttons
    enableBtn.addEventListener("click", enableCompassAndGPS);
    gpsBtn.addEventListener("click", () => requestGPS(false));
    manualToggle.addEventListener("click", () => {
      manualPanel.classList.toggle("hidden");
    });
    citySelect.addEventListener("change", () => {
      const idx = parseInt(citySelect.value, 10);
      if (Number.isNaN(idx) || !PRESET_CITIES[idx]) return;
      const c = PRESET_CITIES[idx];
      setLocation(c.lat, c.lon, null, c.name);
      manualPanel.classList.add("hidden");
      if (!state.compassUnsupported && !state.compassDenied) showWarn("");
    });
    applyManualBtn.addEventListener("click", () => {
      const lat = parseFloat(latInput.value);
      const lon = parseFloat(lonInput.value);
      if (Number.isNaN(lat) || Number.isNaN(lon) || lat < -90 || lat > 90 || lon < -180 || lon > 180) {
        showWarn("Please enter a valid latitude (-90 to 90) and longitude (-180 to 180).");
        return;
      }
      setLocation(lat, lon, null, "Manual");
      manualPanel.classList.add("hidden");
      if (!state.compassUnsupported && !state.compassDenied) showWarn("");
    });

    // Always attach orientation listeners on mount:
    // - On Android / desktop, events flow immediately.
    // - On iOS, if permission was already granted in this session (or triggered by tapping the topbar "Qibla" button),
    //   events flow immediately without needing a second tap!
    if (typeof DeviceOrientationEvent !== "undefined") {
      window.addEventListener("deviceorientationabsolute", onOrientation, true);
      window.addEventListener("deviceorientation", onOrientation, true);
    }

    // If the user just tapped the topbar "Qibla" button on iOS, hide the enable button while permission resolves
    if (compassPermGranted) {
      enableBtn.classList.add("hidden");
    } else if (compassPermPromise) {
      compassPermPromise.then((res) => {
        if (res === "granted") {
          enableBtn.classList.add("hidden");
        } else if (res === "denied") {
          state.compassDenied = true;
          showWarn("Compass permission was denied. Re-open the app or allow Motion & Orientation access in iOS Safari settings.");
          updateGuidance();
        }
      });
    }

    // Auto-request GPS on mount so returning users never have to tap manually
    requestGPS(true);

    updateStaticReadouts();
    state.rafId = requestAnimationFrame(renderLoop);
    window.scrollTo({ top: 0, behavior: "instant" });

    activeCleanup = () => {
      window.removeEventListener("deviceorientationabsolute", onOrientation, true);
      window.removeEventListener("deviceorientation", onOrientation, true);
      if (state.rafId) cancelAnimationFrame(state.rafId);
      if (state.sensorTimer) clearTimeout(state.sensorTimer);
      if (state.gpsWatchId != null && navigator.geolocation) {
        navigator.geolocation.clearWatch(state.gpsWatchId);
      }
    };
  }

  window.QuranQibla = { mount, unmount, requestPermissionFromGesture, computeQiblaBearing, computeDistanceKm };
})();
