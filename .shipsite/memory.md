# Site memory

<!-- site-memory/1 -->

What this site's agents (the engineer, its repairs, the designer and the maker) decided and learned, so a mistake fixed once stays fixed.
Every build, repair and design run reads it first. It is your file: edit, add or delete any line, and add sections of your own.
One line per entry: `- date · what — why: reason (from where)`.
An owner decision that relays your words reads `- date · intent — owner's words: "…" — examples, not rules: … — why: …`: your words kept verbatim, the intent in one sentence, and what you named only as an example.

## Owner decisions
- 2026-12-16 · 只生成预览等待人工验收，不发布也不调整自动化。 — owner's words: "只生成预览，等待人工验收，不发布，不调整自动化。" — why: 操作员要求本轮先出预览由人验收，发布和自动化都不动。 (from owner)
- 2026-12-16 · 保留所有现有导出方式，修复时不可删减。 — owner's words: "保留所有导出方式。" — why: 导出是站点核心功能，操作员明确要求全部保留。 (from owner)

## Never do
_(none yet)_

## Product decisions
- 2026-12-31 · Schedule Maker's time fields accept mobile formats: colon/dot/space/full-width colon separators (9.00, 9 00, 09：00), four digits together (0900, 2130) and hour only (9, 9am, 9 pm), on top of 9:00 AM / 09:00 / 21:00; hour — why: Owner request 2026-12-27 (chg_ux_251649fa2567aa44): mobile "Add to schedule" was rejected for the time format a phone keyboard produces; a later run must not tighten parseTime back or drop the per-field hint and the pre-submit check that names the offending ti (from run_06bd2f9e-8d6)
- 2026-12-24 · Live payments are on for schedule-maker.com: Stripe live keys bound (keysBound=true, mode=live), catalog reused (prod_VonzpZcP71Gapb $4/mo, prod_VonzAPZrRbXZNB $36/yr), relay at owner-payments-f85d35b0.xjtumj.workers.dev — why: 2026-12-24 repair turned on live sales; /api/pay/status verified live and check_site_setup payments ready. (from run_6966e643-b81)

## Open issues
- 2026-12-27 · 本站设计阶段的 render_draft 无法运行（站长未加购云浏览器，owner_browser_unavailable:cloud_browser_held），首页首屏只能用 self_check_draft 做静态自检，draft 停在「已存、未渲染」。 — why: 2026-12-27 设计轮：render_draft 直接报平台错误并要求继续用 check_design；下次设计轮不要再花时间重试浏览器渲染，把 draft 与 brief 交给工程师按系统实现。 (from run_5123b138-387-design)
- 2026-12-20 · 本站云浏览器被站长选择「不加购」而不可用（本月含额已用/云检查关闭），候选浏览器和回退检查均无法实测 /pricing 的 JS 统计与 page_view 网络请求；只能靠静态抓取和代码审读。 — why: 避免每次复查都重复重试浏览器再失败，改为静态+代码验证并如实告知站长局限。 (from dijiang:turn_627832a2e2244832a548)
- 2026-12-17 · Sync remains Coming soon; hosted payment methods, renewal and customer portal cancellation have not been verified live. — why: Free-first preview excludes checkout and sign-in; the owner requested no transactions. (from run_026a7c83-dab)

## Lessons
- 2026-12-27 · 首页 draft 的控件必须与 tool_specs 的输入一一对应：规格里有 id 的输入（如 More options 的 Colour 下拉 #color）在 draft 与构建里都要保留，删掉会让验收用例 select 不到。 — why: 2026-12-27 设计轮评审时误把规格里声明的 Colour 下拉当成多余控件从 draft 删掉，grep 规格后发现它在 inputs 里，又恢复回去；下次先对规格再删控件。 (from run_5123b138-387-design)
- 2026-12-27 · tool_specs 的 jtbd 必须逐字等于 PRD toolPromises 里的那句承诺，不附加任何实现说明；选择器、落位规则和状态文案写进 output.description 与验收用例。 — why: 2026-12-27 设计轮：jtbd 里多写了一段输入/落位规则，被 check_design 判为 tool-spec-promise-merged（把多个承诺折进一句 jtbd），改回逐字后一次通过。 (from run_5123b138-387-design)
- 2026-12-15 · lib/shipsite-funnel.js was never written by the platform on this site; the verbatim source exists in the sibling repo /mnt/HC_Volume_105300089/gh-runners/site-bpm-finder/_work/bpm-finder/bpm-finder/repo/lib/selling-funne — why: run_build_check refuses until the file exists; admission had already passed, so the module-not-found was the only failure; three hand_offs produced no file. (from run_21b07d10-d67)
- 2026-12-15 · tool_specs 验收契约的三条硬格式：错误用例断言必须用 {"kind":"contains","value":"错误文案"} 形式（target 形式不被识别）；动作步骤必须用 do 键（click/type/select/wait-for/assert-text/assert-count/download）；select 输入的 options 必须是 [{"value","label"}] 数组，不能是字符串数组。 — why: Schedule Maker 设计阶段用 target 形式断言与 action 键、字符串选项各被拒一次，按验收器提示改格式后一次通过，避免下个 run 重复试错。 (from run_4e9f11b6-9f2-design)
