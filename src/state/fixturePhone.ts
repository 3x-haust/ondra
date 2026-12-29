const FONT = "Pretendard Variable, Pretendard, -apple-system, sans-serif";
const field = (y: number, text: string) => `<rect x="72" y="${y}" width="1062" height="156" rx="42" fill="#f2f3f5"/><text x="124" y="${y + 95}" font-size="46" fill="#6b6c75">${text}</text>`;
const page = (h: number, top: string) => `<svg xmlns="http://www.w3.org/2000/svg" width="1206" height="${h}" viewBox="0 0 1206 ${h}" font-family="${FONT}"><rect width="1206" height="${h}" fill="#fff"/>${top}<text x="72" y="560" font-size="96" font-weight="700" letter-spacing="-3" fill="#18181b">로그인</text>${field(690, "이메일")}${field(888, "비밀번호")}<rect x="72" y="1136" width="1062" height="164" rx="42" fill="#1f6fd8"/><text x="603" y="1236" font-size="50" font-weight="600" text-anchor="middle" fill="#fff">로그인</text><text x="603" y="1410" font-size="42" text-anchor="middle" fill="#6b6c75">비밀번호 찾기</text><rect x="393" y="${h - 40}" width="420" height="14" rx="7" fill="#18181b"/></svg>`;
const clock = (x: number) => `<text x="${x}" y="116" font-size="50" font-weight="600" text-anchor="middle" fill="#18181b">9:41</text>`;
const IOS = page(2622, `${clock(190)}<rect x="416" y="42" width="374" height="110" rx="55" fill="#000"/><rect x="980" y="78" width="76" height="38" rx="12" fill="#18181b"/>`);
const ANDROID = page(2680, `${clock(130)}<circle cx="603" cy="96" r="30" fill="#000"/><rect x="1060" y="76" width="60" height="38" rx="10" fill="#18181b"/>`);

export const fixtureShot = (platform: string) => `data:image/svg+xml;utf8,${encodeURIComponent(platform === "ios" ? IOS : ANDROID)}#`;
