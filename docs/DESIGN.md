# Ondra design

Read this before changing a screen. The values live in `src/styles/tokens.css`, the shared pieces in `src/ui/kit.tsx`.
`node scripts/design.mjs` fails on spacing off the grid, on raw numbers that have a token, and on tokens that do not exist.

## 1. Principles

1. **The work is the loudest thing on screen.** Navigation, tabs and headers are dimmer than the content.
2. **Structure is felt, not seen.** Things that belong together sit close, groups sit apart. Remove a divider wherever spacing already does its job. No coloured bar on the side or top of a card.
3. **One accent. Colour means state.** Blue is for the main action, selection, focus and "working". Any other hue marks a state (needs you, failed, done, diff). Never add a hue.
4. **No small text that explains.** No line under a title, no hover text that explains, no status everyone can already see. Keep a question, a reason something failed, a result.
5. **One thing to read, one button.** Everything else goes in the ⋯ menu.
6. **Only what needs the person stands out.** Working is a grey •••, needing a look is one dot, done is quiet.
7. **The agent's name is a setting.** Use `agentName()`, never write 메타몽 into a screen.
8. **GitHub is the record.** Issues, PRs, labels and checks show GitHub's own data and words.

## 2. Colour

Only through tokens: text `--ink` `--ink-2` `--ink-3` `--ink-4`; surfaces `--canvas` `--bg` `--card` `--muted`; lines `--line` `--line-soft`;
states `--accent` `--ok` `--warn` `--bad`, each with `-soft`, `-line` and a text tone. Hover is `--hover`, the current row `--row-selected`.
Set colours apart with `--hue-*` (kinds, branches). Things that stay dark in both themes use `--night` and `--night-ink`. Shadows: `--shadow-sm` `--shadow-knob` `--shadow-pop` `--shadow-float`.
`scripts/design.mjs` rejects a raw colour outside `tokens.css`, charts and the PDF sheet. Theme code asks `isDark()` in `src/lib/theme.ts`; never write a `prefers-color-scheme` copy.
Light and dark are both designed: look at both before calling it done.

## 3. The 4px grid

| What | Use |
|---|---|
| Space | `--s-4` `--s-8` `--s-12` `--s-16` `--s-20` `--s-24` `--s-28` `--s-32` `--s-40` `--s-48` `--s-64` `--s-80` |
| Half step | `--s-2`, only inside a chip or between tight rows. 1px only for hairlines |
| Height | `--h-2xs` 20, `--h-xs` 24, `--h-sm` 28, `--h-md` 32, `--h-lg` 36, `--h-xl` 40, `--h-2xl` 48 |
| Text | `--fs-2xs` to `--fs-2xl`; line heights `--lh-2xs` 16, `--lh-sm` 20, `--lh-md` 24, `--lh-lg` 28, `--lh-2xl` 36 |
| Corner | `--r-xs` 4, `--r-sm` 6, `--r-md` 8, `--r-lg` 10, `--r-xl` 12, `--r-2xl` 16, `--r-pill` |

Usual choices: icon to label 8, inside a row 8 to 12, inside a card 12 or 16, between groups 24, sidebar and list rows 32 high with 4 between, controls 28 or 32.
Glyphs of 16px and under, and `top`/`left` nudges that centre something by eye, may sit off the grid.

## 4. Pieces to reuse

Look here first. Write a new piece only when none fits, and put it in `kit.tsx` once a second screen needs it.

| Need | Use |
|---|---|
| Pick one of a few | `Seg` in `ui/kit.tsx` (`sm`, `tabs`) |
| ⋯ button with a menu | `MoreButton` in `ui/kit.tsx` |
| Nothing here, or loading | `Empty` in `ui/kit.tsx`: one short line, at most one button |
| Could not load | `Failed` in `ui/kit.tsx`: what failed, the error, 다시 시도 |
| One line inside a settings group | `GroupNote` in `ui/kit.tsx` |
| Any menu, right click included | `openMenuAt` in `ui/taskMenu.tsx`. Danger last, after a separator |
| Ask before destroying | `confirmAsk` in `ui/taskMenu.tsx` |
| Dialog with fields | `Sheet` in `ui/Sheet.tsx` |
| Fold | `Fold` in `ui/Fold.tsx` |
| Page header | `PageBar` in `views/PageBar.tsx`: it goes into the top row by itself |
| Settings | `Row`, `GroupTitle`, `Switch_`, `PageHead`, `EmptyState` in `views/Settings.tsx` |
| Buttons | classes `btn` (`primary`, `ghost`, `danger`, `sm`) and `icon-btn` (`sm`). One `primary` per screen |
| Icon | `Icon` in `ui/Icon.tsx`, 14 in small controls, 16 elsewhere, 20 in an empty state |

An icon button always has a `title` and an `aria-label` with its name.

## 5. Where a style goes

One file per area, loaded in this order. A later file may override an earlier one, so shared things go in `base.css` and never the other way round.

`tokens` · `base` (elements and shared classes) · `shell` (sidebar, tabs, panel) · `chat` · `canvas` · `pulls` · `changes` · `memory` · `results` · `settings` · `context` · `tools` (browser, terminal) · `viz` · `onboarding` · `devices`

- Change the rule that is there. Do not add a second rule further down to beat it.
- Delete a class from the CSS in the same change that removes it from the screen.
- Prefix a new class with its area (`dev-`, `cv-`, `mt-`).

## 6. Motion

`--dur-fast` hover, `--dur` folds, `--dur-slow` new content, `--dur-drawer` sidebar and panel; `--ease` for small moves, `--ease-drawer` for anything that slides.

1. Motion only for a change the person caused or must notice. No entrance flourishes, no overshoot.
2. The sidebar and panel really change width (`ui/shellMotion.ts`), and nothing flies outside its place. A list that reorders glides (`ui/glide.ts`).
3. Nothing decorative loops.
4. `prefers-reduced-motion` turns movement off.

## 7. Before calling it done

1. `node scripts/design.mjs` and `node scripts/comments.mjs`.
2. Look at it in light and dark, with the sidebar open and collapsed, and at about 700px wide.
3. Hover every row: actions must not cover the text.

## 8. Long text
Names, paths, links and model text can be any length, and English is longer than Korean. Text never wraps one letter per line (변/경) and never runs over its neighbours.
- The base (`src/styles/base.css`, "long text") is `word-break: keep-all; overflow-wrap: break-word`: Korean breaks between words, and a word wider than its line breaks only then. Don't set `overflow-wrap: anywhere` on a row of labels: it lets a flex or grid item shrink to one letter. Use it only on the one element that takes the row's leftover room (a message, a to-do, a path), next to `min-width: 0`.
- Every flex or grid row decides who gives way. Short labels (buttons, "변경", counts, times, chips) get `white-space: nowrap; flex-shrink: 0`. The long one gets `min-width: 0` plus either `overflow: hidden; text-overflow: ellipsis; white-space: nowrap` or wrapping. Grid columns that hold text are `minmax(0, 1fr)`, not `1fr`.
- When a row can't hold everything, something drops whole: a control moves under its name, a state chip hides at a container width, button labels go to their icons. Nothing is cut in half or drawn under another element.
- Tables in messages scroll sideways; their cells keep whole words.
- Before calling UI done, look at it with a very long name, a long path with no spaces, and the English language, in a narrow pane (Zoom 150% on a 1040px window leaves about 700px).

## 9. What the user can press, the model can too
Main, a job and the Discord agent work for the user, often when the user is away from the window, so a feature only a click reaches is one they can't finish. They never say "I can't press Ondra" or ask the user to click something Ondra could do itself.
- A setting the user switches is a key in `src/engine/appSettings.ts` (`ondra_settings`). A button that does something (make a link, add, remove, pin, archive, start, update, show a screen) is an action in `src/engine/appActions.ts` (`ondra_app`): `where` names the button as the user sees it, `about` says what it does, `takes` its arguments. A connected service is `services`.
- A new feature with a button adds its setting or action in the same change, with a test that main can do it.
- The caller acts in its own workspace only: its jobs and projects, never another workspace's.
- Kept for the user alone: letting another device or person in (a pairing ask), security approvals of a job, and secret values (an agent passes a saved secret's name, the value moves inside the app).

## 10. Copy and language

Ondra ships in Korean and English. Every visible string goes through `t()` from
`src/i18n` with the Korean text as the key; the English sits in `src/i18n/en/<area>.ts`.
Write it the way a careful product team writes a dev tool,
not the way a chatbot talks.

### 10.1 Rules
1. Labels are nouns or short noun phrases: `기본 권한`, not `처음에 줄 권한`. Settings rows, tabs, menu items, column titles.
2. Buttons are one or two words, a verb or verb-noun: `저장`, `병합`, `다시 시도`, `작업 만들기`. English: `Save`, `Merge`, `Try again`.
3. Messages (toasts, empty states, errors) are one short sentence in 해요체 at most, and often just a phrase: `저장했어요`, `이슈 없음`. No cheerful filler, no "~해 드릴게요", no "~했답니다", no exclamation marks.
4. No helper text under labels. If a label needs one, the label is wrong. A tooltip may hold one short fact.
5. No internal terms: stdin, JSON, engine, captain, guest, asset, task id. "워크트리" and "브랜치" are fine: the people who use Ondra are developers.
6. Never explain how the product works inside. Say the result or the next step.
7. Errors say what didn't happen and offer one way forward: `불러오지 못했어요 · [다시 시도]`.
8. Numbers over words: `3개`, `64 GB`, `12분 전`.
9. English: sentence case, no period on a label or button, contractions are fine (`Couldn't load`), no "Oops", no "Let's", no "Successfully".

### 10.2 Words (one word per idea, both languages)

| Idea | 한국어 | English |
|---|---|---|
| a unit of work an agent does | 작업 | task |
| the agent of a task's sub-parts | 서브에이전트 | subagent |
| the main conversation | 메인 | Main |
| a folder Ondra knows | 프로젝트 | project |
| 회사 / 개인 split | 워크스페이스 | workspace |
| what the agent remembers | 메모리 | memory |
| files and pages a task made | 결과물 | results |
| the overview of all tasks | 캔버스 | canvas |
| a task waiting on the person | 응답 필요 | needs reply |
| answer it | 응답 | reply |
| a finished task whose worktree waits for a merge | 병합 필요 | ready to merge |
| states | 진행 중 · 대기 · 일시정지 · 완료 · 실패 · 병합 필요 | running · queued · paused · done · failed · ready to merge |
| a task with no project | 프로젝트 없음 | no project |
| put a task's changes back | 병합 | merge |
| throw them away | 버리기 | discard |
| hand an issue to an agent | 작업 만들기 | start task |
| instructions for every task | 공통 지침 | global instructions |
| skills / hooks / tools / permissions | 스킬 · 훅 · 도구 · 권한 | skills · hooks · tools · permissions |
| model effort | 추론 강도 | effort |

Never: 일 (for a task), 맡기기, 대장, 기억 (as the feature name), 공간, 합치기, 답 필요, 끝남.

### 10.3 Bad → good

| Bad | 한국어 | English |
|---|---|---|
| 한 번에 하는 일 | 동시 작업 수 | Concurrent tasks |
| 한 번에 하는 무거운 일 | 빌드·시뮬레이터 작업 동시 수 | Concurrent build and simulator tasks |
| 일마다 따로 작업하기 | 작업마다 새 워크트리 | New worktree for each task |
| PR 지켜보기 | PR 리뷰 자동 대응 (off the page; main switches it) | Follow up on PR reviews |
| 확인된 버그 수정은 바로 합치기 | 확인된 버그 수정은 바로 병합 | Merge checked fixes without asking |
| 작업 끝나면 앱에서 직접 확인 | 끝내기 전에 앱 직접 실행해 보기 | Run the app before finishing |
| 반복한 규칙은 자동 검사로 | 말한 규칙을 코드로 지키기 | Let code hold your rules |
| 스킬 다듬기 제안 | 스킬 고치기 제안 | Suggest skill fixes |
| 작업 브라우저 미리보기 | 작업 브라우저 작게 띄우기 | Show the job browser small |
| 작업 끝 소리 | 알림 소리 | Alert sound |
| 자동으로 기억 | 메모리 자동 저장 | Save memories automatically |
| 일이 띄운 앱은 뒤에 | 내 창 앞에 두기 | Keep my window in front |
| 일로 맡기기 | 작업 만들기 | Start task |
| 원래 폴더에 합치기 | 병합 | Merge |
| 작업이 성공적으로 완료되었습니다. | 완료 | Done |
| 오류가 발생했습니다. 잠시 후 다시 시도해 주십시오. | 실패했어요 · [다시 시도] | Failed · [Try again] |
| 표시할 항목이 없습니다. | 없음 | Nothing here |
| AI가 분석 중입니다… | 보는 중 | Looking |
