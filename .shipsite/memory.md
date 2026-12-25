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
- 2026-12-24 · Live payments are on for schedule-maker.com: Stripe live keys bound (keysBound=true, mode=live), catalog reused (prod_VonzpZcP71Gapb $4/mo, prod_VonzAPZrRbXZNB $36/yr), relay at owner-payments-f85d35b0.xjtumj.workers.dev — why: 2026-12-24 repair turned on live sales; /api/pay/status verified live and check_site_setup payments ready. (from run_6966e643-b81)

## Open issues
- 2026-12-20 · 本站云浏览器被站长选择「不加购」而不可用（本月含额已用/云检查关闭），候选浏览器和回退检查均无法实测 /pricing 的 JS 统计与 page_view 网络请求；只能靠静态抓取和代码审读。 — why: 避免每次复查都重复重试浏览器再失败，改为静态+代码验证并如实告知站长局限。 (from dijiang:turn_627832a2e2244832a548)
- 2026-12-17 · Sync remains Coming soon; hosted payment methods, renewal and customer portal cancellation have not been verified live. — why: Free-first preview excludes checkout and sign-in; the owner requested no transactions. (from run_026a7c83-dab)

## Lessons
- 2026-12-15 · lib/shipsite-funnel.js was never written by the platform on this site; the verbatim source exists in the sibling repo /mnt/HC_Volume_105300089/gh-runners/site-bpm-finder/_work/bpm-finder/bpm-finder/repo/lib/selling-funne — why: run_build_check refuses until the file exists; admission had already passed, so the module-not-found was the only failure; three hand_offs produced no file. (from run_21b07d10-d67)
- 2026-12-15 · tool_specs 验收契约的三条硬格式：错误用例断言必须用 {"kind":"contains","value":"错误文案"} 形式（target 形式不被识别）；动作步骤必须用 do 键（click/type/select/wait-for/assert-text/assert-count/download）；select 输入的 options 必须是 [{"value","label"}] 数组，不能是字符串数组。 — why: Schedule Maker 设计阶段用 target 形式断言与 action 键、字符串选项各被拒一次，按验收器提示改格式后一次通过，避免下个 run 重复试错。 (from run_4e9f11b6-9f2-design)
