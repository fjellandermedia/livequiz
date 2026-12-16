// Julscener som visas på storskärmen medan en låt spelas, plus snöfall.
//
// Scenerna är ritade i SVG och animeras med CSS. De följer musiken via två
// CSS-variabler på .scene: --lvl (ljudnivå 0–1) och --kick (slag i basen 0–1).
// Nivåerna räknas fram i förväg ur ljudfilen (decodeAudioData) och följer
// audio.currentTime. Själva uppspelningen kopplas aldrig genom Web Audio, så
// ljudet kan inte bli tyst om analysen misslyckas. Då används en jämn puls i stället.

export const SCENES = ["gran", "vinyl", "kulor", "pepparkakor"];

/** Vilken scen ska visas? Namn från quizfilen, annars växlar den efter frågans plats i quizet. */
export function pickScene(name, index) {
  if (SCENES.includes(name)) return name;
  if (name === "ingen") return null;
  return SCENES[index % SCENES.length];
}

export function sceneHtml(name, index) {
  const kind = pickScene(name, index);
  if (!kind) return null;
  return `<div class="scene scene-${kind}" aria-hidden="true">${BUILD[kind]()}</div>`;
}

// ================= Hjälpfunktioner =================

const f1 = (n) => Math.round(n * 10) / 10;

/** Deterministisk slump, så att scenen ser likadan ut varje gång. */
function rng(seed) {
  let s = seed;
  return () => ((s = (s * 16807) % 2147483647) - 1) / 2147483646;
}

const quad = (p0, p1, p2, t) => [
  (1 - t) ** 2 * p0[0] + 2 * (1 - t) * t * p1[0] + t * t * p2[0],
  (1 - t) ** 2 * p0[1] + 2 * (1 - t) * t * p1[1] + t * t * p2[1],
];

const LIGHTS = ["#ff4d5e", "#ffd34d", "#4dc3ff", "#ff7ae0", "#7dff8a"];

const lightDefs = (p) =>
  LIGHTS.map(
    (c, i) =>
      `<radialGradient id="${p}h${i}"><stop offset="0" stop-color="#fff" stop-opacity=".95"/><stop offset=".22" stop-color="${c}" stop-opacity=".9"/><stop offset="1" stop-color="${c}" stop-opacity="0"/></radialGradient>`,
  ).join("");

function bulb(p, x, y, i, r = 3.2) {
  const c = i % LIGHTS.length;
  const d = f1(-((i * 0.37) % 1.7));
  return `<g transform="translate(${f1(x)} ${f1(y)})"><circle class="halo" r="${r * 3.4}" fill="url(#${p}h${c})" style="--d:${d}s"/><circle r="${r}" fill="${LIGHTS[c]}"/><circle r="${r * 0.4}" cx="${-r * 0.3}" cy="${-r * 0.3}" fill="#fff" opacity=".7"/></g>`;
}

function starPath(cx, cy, R, r, points = 5) {
  let d = "";
  for (let i = 0; i < points * 2; i++) {
    const a = (Math.PI / points) * i - Math.PI / 2;
    const rad = i % 2 ? r : R;
    d += `${i ? "L" : "M"}${f1(cx + rad * Math.cos(a))},${f1(cy + rad * Math.sin(a))}`;
  }
  return d + "Z";
}

const sparkle = (x, y, s) =>
  `M${x},${y - s}Q${x},${y} ${x + s},${y}Q${x},${y} ${x},${y + s}Q${x},${y} ${x - s},${y}Q${x},${y} ${x},${y - s}Z`;

// Snötäcke som tonar ut mot kanterna.
const snowGround = (p, fill = "#f4f8ff") =>
  `<linearGradient id="${p}fade" x1="0" x2="1"><stop offset="0" stop-color="#fff" stop-opacity="0"/><stop offset=".16" stop-color="#fff"/><stop offset=".84" stop-color="#fff"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></linearGradient>
   <mask id="${p}mask" maskContentUnits="userSpaceOnUse"><rect x="0" y="230" width="400" height="80" fill="url(#${p}fade)"/></mask>
   <g mask="url(#${p}mask)">
     <path d="M0,268 Q70,248 150,262 T300,258 T400,262 V300 H0Z" fill="#c9d8f0" opacity=".55"/>
     <path d="M0,276 Q90,256 190,270 T400,266 V300 H0Z" fill="${fill}"/>
   </g>`;

const svg = (body) => `<svg viewBox="0 0 400 300" preserveAspectRatio="xMidYMid meet">${body}</svg>`;

// ================= Scener =================

const BUILD = {
  gran() {
    const cx = 200;
    const tiers = [
      { ty: 34, y: 108, w: 56 },
      { ty: 70, y: 168, w: 80 },
      { ty: 110, y: 234, w: 106 },
    ];
    const tierPath = ({ ty, y, w }) =>
      `M${cx},${ty}Q${cx - w * 0.42},${f1(ty + (y - ty) * 0.62)} ${cx - w},${y}Q${cx},${y + 18} ${cx + w},${y}Q${cx + w * 0.42},${f1(ty + (y - ty) * 0.62)} ${cx},${ty}Z`;

    let garlands = "";
    let bulbs = "";
    let n = 0;
    tiers.forEach(({ ty, y, w }, ti) => {
      // En girlang snett över varje våning och en ljusslinga längs kanten.
      const fa = ti % 2 ? 0.42 : 0.5;
      const fb = 0.86;
      const sideA = ti % 2 ? 1 : -1;
      const p0 = [cx + sideA * w * fa * 0.95, ty + (y - ty) * fa];
      const p2 = [cx - sideA * w * fb * 0.95, ty + (y - ty) * fb];
      const p1 = [(p0[0] + p2[0]) / 2, (p0[1] + p2[1]) / 2 + 16];
      garlands += `<path d="M${f1(p0[0])},${f1(p0[1])}Q${f1(p1[0])},${f1(p1[1])} ${f1(p2[0])},${f1(p2[1])}" fill="none" stroke="#f3c64f" stroke-width="2.4" stroke-linecap="round" opacity=".9"/>`;
      for (let t = 0.1; t < 0.95; t += 0.16) {
        const [x, yy] = quad(p0, p1, p2, t);
        bulbs += bulb("g", x, yy, n++);
      }
      for (let t = 0.12; t < 0.95; t += 0.19) {
        const [x, yy] = quad([cx - w * 0.92, y - 3], [cx, y + 14], [cx + w * 0.92, y - 3], t);
        bulbs += bulb("g", x, yy, n++ + 2);
      }
    });

    const rays = Array.from({ length: 12 }, (_, i) => `<path d="M0,0L-3,-56L3,-56Z" transform="rotate(${i * 30})"/>`).join("");
    const gifts = [
      { x: 112, w: 46, h: 34, c: "#d83a4b", r: "#ffd34d", k: 6 },
      { x: 236, w: 40, h: 28, c: "#2f6fd6", r: "#f4f8ff", k: 9 },
      { x: 270, w: 34, h: 40, c: "#e8a400", r: "#d83a4b", k: 5 },
    ]
      .map(
        ({ x, w, h, c, r, k }) => `<g class="gift" style="--k:${k}px">
          <rect x="${x}" y="${270 - h}" width="${w}" height="${h}" rx="3" fill="${c}"/>
          <rect x="${x}" y="${270 - h}" width="${w}" height="${h}" rx="3" fill="url(#gshade)"/>
          <rect x="${x + w / 2 - 3}" y="${270 - h}" width="6" height="${h}" fill="${r}"/>
          <rect x="${x}" y="${270 - h * 0.62}" width="${w}" height="5" fill="${r}"/>
          <ellipse cx="${x + w / 2 - 7}" cy="${268 - h}" rx="8" ry="5" fill="none" stroke="${r}" stroke-width="3" transform="rotate(-20 ${x + w / 2 - 7} ${268 - h})"/>
          <ellipse cx="${x + w / 2 + 7}" cy="${268 - h}" rx="8" ry="5" fill="none" stroke="${r}" stroke-width="3" transform="rotate(20 ${x + w / 2 + 7} ${268 - h})"/>
        </g>`,
      )
      .join("");

    return svg(`<defs>${lightDefs("g")}
        <linearGradient id="gtree" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#3fbf6e"/><stop offset=".55" stop-color="#1c7a43"/><stop offset="1" stop-color="#0d4426"/></linearGradient>
        <linearGradient id="gshade" x1="0" y1="0" x2="1" y2="0"><stop offset=".55" stop-color="#000" stop-opacity="0"/><stop offset="1" stop-color="#000" stop-opacity=".25"/></linearGradient>
        <radialGradient id="gstarglow"><stop offset="0" stop-color="#fff3b0" stop-opacity=".9"/><stop offset=".35" stop-color="#ffd34d" stop-opacity=".45"/><stop offset="1" stop-color="#ffd34d" stop-opacity="0"/></radialGradient>
        <linearGradient id="gstar" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fff6c2"/><stop offset=".6" stop-color="#ffd34d"/><stop offset="1" stop-color="#e09a12"/></linearGradient>
        <radialGradient id="gback"><stop offset="0" stop-color="#ffe9a8" stop-opacity=".22"/><stop offset="1" stop-color="#ffe9a8" stop-opacity="0"/></radialGradient>
      </defs>
      <ellipse class="beat-glow" cx="200" cy="160" rx="190" ry="150" fill="url(#gback)"/>
      ${snowGround("g")}
      <rect x="188" y="232" width="24" height="34" rx="3" fill="#6b3f22"/>
      ${[...tiers].reverse().map((t) => `<path d="${tierPath(t)}" fill="url(#gtree)"/>`).join("")}
      ${tiers.map(({ ty, y, w }) => `<path d="M${cx - w * 0.5},${f1(ty + (y - ty) * 0.6)}Q${cx - w * 0.2},${f1(ty + (y - ty) * 0.5)} ${cx - 4},${ty + 14}" fill="none" stroke="#7ee0a0" stroke-width="2" opacity=".35" stroke-linecap="round"/>`).join("")}
      ${garlands}${bulbs}
      <g transform="translate(200 30)">
        <g class="star-rays" fill="#ffe27a" opacity=".35">${rays}</g>
        <circle class="star-glow" r="34" fill="url(#gstarglow)"/>
        <path class="star" d="${starPath(0, 0, 19, 8)}" fill="url(#gstar)" stroke="#fff3b0" stroke-width="1.2" stroke-linejoin="round"/>
      </g>
      ${gifts}`);
  },

  vinyl() {
    let grooves = "";
    for (let r = 46; r <= 108; r += 2.6) grooves += `<circle r="${f1(r)}" fill="none" stroke="#fff" stroke-opacity="${r % 5.2 < 2.6 ? 0.07 : 0.035}" stroke-width=".7"/>`;
    const wedge = (a0, a1, r0, r1) => {
      const p = (a, r) => `${f1(r * Math.cos(a))},${f1(r * Math.sin(a))}`;
      return `M${p(a0, r0)}L${p(a0, r1)}A${r1},${r1} 0 0 1 ${p(a1, r1)}L${p(a1, r0)}A${r0},${r0} 0 0 0 ${p(a0, r0)}Z`;
    };
    const rad = (d) => (d * Math.PI) / 180;
    const notes = [
      { x: 92, y: 150, u: "vn1", c: "#ffd34d", dx: -46, r: -18, d: 0 },
      { x: 300, y: 118, u: "vn2", c: "#ff6b7a", dx: 40, r: 16, d: -0.7 },
      { x: 120, y: 90, u: "vn2", c: "#7dff8a", dx: -30, r: -10, d: -1.4 },
      { x: 280, y: 200, u: "vn1", c: "#f4f8ff", dx: 52, r: 22, d: -2.1 },
      { x: 100, y: 214, u: "vn1", c: "#ff6b7a", dx: -50, r: -24, d: -2.8 },
      { x: 312, y: 70, u: "vn1", c: "#ffd34d", dx: 30, r: 12, d: -3.5 },
    ]
      .map(
        ({ x, y, u, c, dx, r, d }) =>
          `<g transform="translate(${x} ${y})"><use href="#${u}" class="note" fill="${c}" style="--dx:${dx}px;--r:${r}deg;--d:${d}s"/></g>`,
      )
      .join("");
    const ring = (txt, r) =>
      `<path id="vtext" d="M0,${r}A${r},${r} 0 1 1 0.01,${r}" fill="none"/><text font-size="8.5" font-weight="800" letter-spacing="2.4" fill="#fff4dc"><textPath href="#vtext">${txt}</textPath></text>`;

    return svg(`<defs>
        <radialGradient id="vlabel" cx=".4" cy=".35"><stop offset="0" stop-color="#ff6b6b"/><stop offset=".7" stop-color="#c81d32"/><stop offset="1" stop-color="#8e0f22"/></radialGradient>
        <linearGradient id="vshine" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#fff" stop-opacity=".22"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></linearGradient>
        <linearGradient id="varm" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#9aa3b5"/><stop offset=".5" stop-color="#f1f4fa"/><stop offset="1" stop-color="#8b93a6"/></linearGradient>
        <radialGradient id="vglow"><stop offset=".72" stop-color="#ffd34d" stop-opacity="0"/><stop offset=".8" stop-color="#ffd34d" stop-opacity=".55"/><stop offset="1" stop-color="#ffd34d" stop-opacity="0"/></radialGradient>
        <symbol id="vn1" viewBox="0 0 20 30" width="20" height="30" overflow="visible"><ellipse cx="6" cy="24" rx="6.2" ry="4.6" transform="rotate(-22 6 24)"/><rect x="10.4" y="1" width="2.2" height="23"/><path d="M12.6,1q9,4 6.5,15q-1.2,-6.5 -6.5,-8.5z"/></symbol>
        <symbol id="vn2" viewBox="0 0 30 30" width="30" height="30" overflow="visible"><ellipse cx="5.5" cy="25" rx="5.8" ry="4.3" transform="rotate(-22 5.5 25)"/><ellipse cx="22.5" cy="21" rx="5.8" ry="4.3" transform="rotate(-22 22.5 21)"/><rect x="9.6" y="3" width="2.1" height="22"/><rect x="26.6" y="-1" width="2.1" height="22"/><path d="M9.6,3L28.7,-1V4.2L9.6,8.2Z"/></symbol>
      </defs>
      <g transform="translate(200 152)">
        <circle class="beat-ring" r="150" fill="url(#vglow)"/>
        <ellipse cx="6" cy="10" rx="116" ry="116" fill="#000" opacity=".35"/>
        <g class="spin">
          <circle r="114" fill="#121214"/>
          ${grooves}
          <circle r="114" fill="none" stroke="#2c2c33" stroke-width="2"/>
          <circle r="42" fill="url(#vlabel)"/>
          <circle r="38" fill="none" stroke="#fff4dc" stroke-width=".8" opacity=".7"/>
          ${ring("GOD JUL ✦ GOD JUL ✦", 30)}
          <path d="${starPath(0, 0, 11, 4.5, 6)}" fill="#ffd34d"/>
          <circle r="3" fill="#121214"/>
        </g>
        <path d="${wedge(rad(-150), rad(-115), 46, 112)}" fill="url(#vshine)"/>
        <path d="${wedge(rad(30), rad(62), 46, 112)}" fill="url(#vshine)" opacity=".6"/>
      </g>
      <g transform="translate(86 60)"><g class="holly">
        <path d="M0,0C10,-14 30,-14 40,-4C32,-2 30,6 22,6C20,0 10,2 0,0Z" fill="#1f8a4c"/>
        <path d="M0,0C-6,-16 6,-32 20,-36C18,-28 26,-22 20,-14C14,-16 8,-8 0,0Z" fill="#2aa35d"/>
        <circle cx="-2" cy="4" r="6" fill="#d8253a"/><circle cx="9" cy="8" r="5.5" fill="#e63a4e"/><circle cx="3" cy="-6" r="5" fill="#c81d32"/>
        <circle cx="-4" cy="2" r="1.6" fill="#fff" opacity=".7"/>
      </g></g>
      <g class="tonearm" transform="translate(342 58)">
        <circle r="17" fill="url(#varm)"/><circle r="7" fill="#5b6275"/>
        <path d="M0,0L-30,92L-50,118" fill="none" stroke="url(#varm)" stroke-width="5.5" stroke-linecap="round" stroke-linejoin="round"/>
        <rect x="-60" y="112" width="20" height="13" rx="2" fill="#d5dae5" transform="rotate(38 -50 118)"/>
      </g>
      ${notes}`);
  },

  kulor() {
    const rnd = rng(7);
    const sparkles = Array.from({ length: 16 }, (_, i) => {
      const x = f1(20 + rnd() * 360);
      const y = f1(60 + rnd() * 220);
      const s = f1(3 + rnd() * 5);
      return `<path class="twinkle" d="${sparkle(x, y, s)}" fill="#fff6c8" style="--d:${f1(-rnd() * 3)}s;--t:${f1(1.6 + rnd() * 1.8)}s"/>`;
    }).join("");
    const balls = [
      { x: 62, len: 78, r: 30, c: ["#ff8a8a", "#d8253a", "#7c0d1c"], band: "#ffd34d" },
      { x: 131, len: 132, r: 26, c: ["#8fd3ff", "#2f6fd6", "#12306e"], band: "#f4f8ff" },
      { x: 200, len: 96, r: 36, c: ["#fff1a6", "#e8a400", "#8a5a00"], band: "#d8253a" },
      { x: 269, len: 146, r: 25, c: ["#9dffb0", "#1f9a52", "#0b4a26"], band: "#ffd34d" },
      { x: 338, len: 84, r: 30, c: ["#e7b6ff", "#9b5de5", "#4b1f80"], band: "#f4f8ff" },
    ]
      .map(({ x, len, r, c, band }, i) => {
        const ay = 22;
        const cy = ay + len + r;
        const zig = Array.from({ length: 9 }, (_, k) => `${f1(x - r + (k * r) / 4)},${f1(cy + (k % 2 ? -5 : 4))}`).join(" ");
        return `<g class="swing" style="transform-origin:${x}px ${ay}px;--sd:${f1(2.1 + (i % 3) * 0.45)}s;--sa:${4 + (i % 2) * 3}deg;--d:${f1(-i * 0.6)}s">
          <line x1="${x}" y1="${ay}" x2="${x}" y2="${cy - r - 6}" stroke="#e9d7a5" stroke-width="1.3"/>
          <rect x="${x - 6}" y="${cy - r - 9}" width="12" height="10" rx="2" fill="#d9b048"/>
          <circle cx="${x}" cy="${cy - r - 11}" r="3.5" fill="none" stroke="#d9b048" stroke-width="1.6"/>
          <radialGradient id="kb${i}" cx=".36" cy=".32" r=".75"><stop offset="0" stop-color="${c[0]}"/><stop offset=".5" stop-color="${c[1]}"/><stop offset="1" stop-color="${c[2]}"/></radialGradient>
          <clipPath id="kc${i}"><circle cx="${x}" cy="${cy}" r="${r}"/></clipPath>
          <circle cx="${x}" cy="${cy}" r="${r}" fill="url(#kb${i})"/>
          <g clip-path="url(#kc${i})" opacity=".9">
            <polyline points="${zig}" fill="none" stroke="${band}" stroke-width="2.6" stroke-linejoin="round"/>
            <rect x="${x - r}" y="${cy - r * 0.42}" width="${2 * r}" height="2.2" fill="${band}"/>
            <rect x="${x - r}" y="${cy + r * 0.36}" width="${2 * r}" height="2.2" fill="${band}"/>
          </g>
          <ellipse cx="${f1(x - r * 0.38)}" cy="${f1(cy - r * 0.42)}" rx="${f1(r * 0.28)}" ry="${f1(r * 0.17)}" fill="#fff" opacity=".55" transform="rotate(-35 ${f1(x - r * 0.38)} ${f1(cy - r * 0.42)})"/>
          <path class="glint" d="${sparkle(f1(x + r * 0.55), f1(cy - r * 0.55), 7)}" fill="#fff"/>
        </g>`;
      })
      .join("");
    const garland = `<path d="M-10,14Q45,36 100,18T200,18T300,18T410,14" fill="none" stroke="#0f5a30" stroke-width="14" stroke-linecap="round"/>
      <path d="M-10,14Q45,36 100,18T200,18T300,18T410,14" fill="none" stroke="#2aa35d" stroke-width="12" stroke-dasharray="2 3" stroke-linecap="round"/>
      ${[30, 100, 170, 240, 305, 370].map((x, i) => bulb("k", x, i % 2 ? 22 : 26, i * 2 + 1, 2.8)).join("")}`;
    return svg(`<defs>${lightDefs("k")}</defs>${sparkles}${balls}${garland}`);
  },

  pepparkakor() {
    // Ljusslinga i tre bågar överst.
    let lights = "";
    let n = 0;
    const hooks = [-10, 135, 265, 410];
    for (let h = 0; h < 3; h++) {
      const p0 = [hooks[h], 22];
      const p2 = [hooks[h + 1], 22];
      const p1 = [(p0[0] + p2[0]) / 2, 74];
      lights += `<path d="M${p0[0]},${p0[1]}Q${p1[0]},${p1[1]} ${p2[0]},${p2[1]}" fill="none" stroke="#24452f" stroke-width="2"/>`;
      for (let t = 0.1; t < 0.95; t += 0.135) {
        const [x, y] = quad(p0, p1, p2, t);
        lights += bulb("p", x, y + 4, n++, 3.4);
      }
    }
    const man = (i) => `
      <g class="hop" style="--k:${12 + (i % 2) * 6}px">
        <g class="dancer" style="--dd:${i % 2 ? -0.5 : 0}s">
          <ellipse cx="0" cy="2" rx="26" ry="5" fill="#000" opacity=".18"/>
          <g fill="none" stroke="#c27a3e" stroke-linecap="round" stroke-linejoin="round">
            <path d="M0,-40L-16,-5M0,-40L16,-5" stroke-width="17"/>
            <path d="M-34,${i % 2 ? -84 : -70}L0,-62L34,${i % 2 ? -70 : -84}" stroke-width="15"/>
          </g>
          <ellipse cx="0" cy="-50" rx="17" ry="22" fill="#c27a3e"/>
          <circle cy="-94" r="18" fill="#c27a3e"/>
          <g fill="none" stroke="#fff" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
            <path d="M-24,-5l4,-5l4,5l4,-5M8,-5l4,-5l4,5l4,-5"/>
            <path d="M-35,${i % 2 ? -77 : -63}l4,-4l3,5M30,${i % 2 ? -63 : -77}l4,-4l3,5"/>
            <path d="M-7,-88Q0,-81 7,-88"/>
          </g>
          <circle cx="-6.5" cy="-98" r="2.6" fill="#fff"/><circle cx="6.5" cy="-98" r="2.6" fill="#fff"/>
          <circle cx="-12" cy="-89" r="3" fill="#ff7a8a" opacity=".55"/><circle cx="12" cy="-89" r="3" fill="#ff7a8a" opacity=".55"/>
          <circle cy="-62" r="3.6" fill="#e63a4e"/><circle cy="-50" r="3.6" fill="#2aa35d"/><circle cy="-38" r="3.6" fill="#f4f8ff"/>
          <path d="M-8,-72l8,4l8,-4v7l-8,-4l-8,4z" fill="${["#e63a4e", "#2f6fd6", "#e8a400", "#2aa35d"][i]}"/>
        </g>
      </g>`;
    return svg(`<defs>${lightDefs("p")}
        <radialGradient id="pmoon" cx=".4" cy=".4"><stop offset="0" stop-color="#fffbe8"/><stop offset="1" stop-color="#ffe39a"/></radialGradient>
        <radialGradient id="pmoonglow"><stop offset=".4" stop-color="#fff3c4" stop-opacity=".35"/><stop offset="1" stop-color="#fff3c4" stop-opacity="0"/></radialGradient>
      </defs>
      <circle class="beat-glow" cx="345" cy="118" r="60" fill="url(#pmoonglow)"/>
      <circle cx="345" cy="118" r="22" fill="url(#pmoon)"/>
      <circle cx="338" cy="112" r="4" fill="#f1d98a" opacity=".6"/><circle cx="351" cy="125" r="3" fill="#f1d98a" opacity=".6"/>
      ${snowGround("p")}
      ${[70, 160, 250, 340].map((x, i) => `<g transform="translate(${x} 272)">${man(i)}</g>`).join("")}
      ${lights}`);
  },
};

// ================= Ljudanalys och snö =================

const envCache = new Map();

/** Räknar fram ljudnivå och basslag (60 värden per sekund) ur en ljudfil. */
function analyze(url) {
  if (!url || url.startsWith("data:")) return Promise.resolve(null); // t.ex. den tysta ljudfilen som låser upp ljudet
  if (!envCache.has(url)) {
    envCache.set(
      url,
      (async () => {
        const res = await fetch(url);
        if (!res.ok) throw new Error(res.status);
        const ab = await new OfflineAudioContext(1, 1, 44100).decodeAudioData(await res.arrayBuffer());
        const a = ab.getChannelData(0);
        const b = ab.numberOfChannels > 1 ? ab.getChannelData(1) : a;
        const fps = 60;
        const hop = Math.round(ab.sampleRate / fps);
        const n = Math.ceil(ab.length / hop);
        const rms = new Float32Array(n);
        const bass = new Float32Array(n);
        const k = 1 - Math.exp((-2 * Math.PI * 130) / ab.sampleRate);
        let y1 = 0;
        let y2 = 0;
        for (let f = 0; f < n; f++) {
          let s1 = 0;
          let s2 = 0;
          const end = Math.min(ab.length, (f + 1) * hop);
          for (let i = f * hop; i < end; i++) {
            const x = (a[i] + b[i]) * 0.5;
            y1 += k * (x - y1);
            y2 += k * (y1 - y2);
            s1 += x * x;
            s2 += y2 * y2;
          }
          const c = end - f * hop || 1;
          rms[f] = Math.sqrt(s1 / c);
          bass[f] = Math.sqrt(s2 / c);
        }
        // Slag = basen stiger tydligt över sitt närmaste medelvärde.
        const onset = new Float32Array(n);
        let sum = 0;
        const W = 18;
        for (let f = 0; f < n; f++) {
          sum += bass[f] - (f >= W ? bass[f - W] : 0);
          const mean = sum / Math.min(f + 1, W);
          onset[f] = Math.max(0, bass[f] - mean * 1.12);
        }
        const pct = (arr, p) => {
          const s = Float32Array.from(arr).sort();
          return s[Math.floor((s.length - 1) * p)] || 1e-6;
        };
        const lr = pct(rms, 0.95);
        const lo = pct(onset, 0.97);
        const lvl = new Float32Array(n);
        const kick = new Float32Array(n);
        let prev = 0;
        for (let f = 0; f < n; f++) {
          lvl[f] = Math.min(1, Math.sqrt(rms[f] / lr));
          prev = Math.max(Math.min(1, onset[f] / lo), prev * 0.86);
          kick[f] = prev;
        }
        return { fps, n, lvl, kick };
      })().catch(() => null),
    );
  }
  return envCache.get(url);
}

/** Startar snöfall och musikanalys. Anropas en gång när värdsidan laddas. */
export function initVisuals(audio, host) {
  const canvas = document.createElement("canvas");
  canvas.className = "snow";
  host.prepend(canvas);
  const g = canvas.getContext("2d");
  const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;

  let env = null;
  let envUrl = "";
  let raf = 0;
  let last = 0;
  let amount = 0;
  let lvl = 0;
  let kick = 0;
  let w = 0;
  let h = 0;

  const rnd = Math.random;
  const flake = (anyY) => ({
    x: rnd(),
    y: anyY ? rnd() : -0.05,
    z: 0.35 + rnd() * 0.65, // djup: större, snabbare och ljusare nära
    ph: rnd() * Math.PI * 2,
  });
  const flakes = Array.from({ length: 170 }, () => flake(true));

  function start() {
    if (!raf) {
      last = performance.now();
      raf = requestAnimationFrame(frame);
    }
  }

  audio.addEventListener("playing", () => {
    const url = audio.currentSrc;
    if (url !== envUrl) {
      envUrl = url;
      env = null;
      analyze(url).then((e) => {
        if (envUrl === url) env = e;
      });
    }
    start();
  });

  function frame(now) {
    const dt = Math.min(0.05, (now - last) / 1000);
    last = now;
    const scene = document.querySelector(".scene");
    const playing = !audio.paused && !audio.ended;

    let tl = 0;
    let tk = 0;
    if (playing) {
      const t = audio.currentTime;
      if (env) {
        const i = Math.min(env.n - 1, Math.max(0, Math.floor(t * env.fps)));
        tl = env.lvl[i];
        tk = env.kick[i];
      } else {
        // Ingen analys (än): jämn puls i 120 slag per minut.
        tl = 0.6 + 0.2 * Math.sin(t * Math.PI);
        tk = Math.exp(-((t * 2) % 1) * 5);
      }
      const v = audio.muted ? 0.6 : Math.min(1, audio.volume * 1.2);
      tl *= v;
      tk *= v;
    }
    lvl += (tl - lvl) * Math.min(1, dt * 14);
    kick = tk > kick ? tk : kick + (tk - kick) * Math.min(1, dt * 12);
    if (scene) {
      scene.style.setProperty("--lvl", lvl.toFixed(3));
      scene.style.setProperty("--kick", kick.toFixed(3));
    }

    // Snön tonas in när en låt spelas och ut när den slutar.
    const want = playing && scene && !reduced ? 1 : 0;
    amount += (want - amount) * Math.min(1, dt * (want ? 1.2 : 0.8));

    const cw = host.clientWidth;
    const ch = host.clientHeight;
    const dpr = Math.min(2, devicePixelRatio || 1);
    if (cw * dpr !== w || ch * dpr !== h) {
      w = canvas.width = cw * dpr;
      h = canvas.height = ch * dpr;
    }
    g.clearRect(0, 0, w, h);
    if (amount > 0.01) {
      const speed = 0.75 + lvl * 0.7 + kick * 0.5;
      const size = Math.min(w, h) / 900;
      g.fillStyle = "#fff";
      for (const f of flakes) {
        f.y += ((dt * (40 + 70 * f.z) * speed) / ch) * (1 + f.z * 0.3);
        f.ph += dt * (0.6 + f.z);
        f.x += (Math.sin(f.ph) * 12 * dt) / cw + (dt * 6) / cw;
        if (f.y > 1.03) Object.assign(f, flake(false));
        if (f.x > 1.02) f.x -= 1.04;
        g.globalAlpha = amount * (0.25 + 0.6 * f.z);
        g.beginPath();
        g.arc(f.x * w, f.y * h, (1 + f.z * 3.2) * size * dpr * 1.6, 0, Math.PI * 2);
        g.fill();
      }
      g.globalAlpha = 1;
    }

    if (!playing && amount <= 0.01 && lvl < 0.005 && kick < 0.005) {
      raf = 0;
      if (scene) scene.style.setProperty("--kick", "0");
      return;
    }
    raf = requestAnimationFrame(frame);
  }
}
