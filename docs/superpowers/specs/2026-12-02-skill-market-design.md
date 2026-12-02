# 技能市场（skills.sh）

## 背景

目标：不用离开应用、不用自己找 GitHub 地址，就能浏览、检查并添加公开技能。

对比了 12 个同类工具的代码：7 个接了 skills.sh（CC Switch、Skills Hub、HarnessKit 等），ClawHub 只有 3 个接，其中 2 个只给 OpenClaw 用。skills.sh 不需要登录，搜索、下载和安全扫描都有公开接口，所以只接 skills.sh。

skills.sh 的接口（`https://www.skills.sh`，不带 www 的页面会 308 跳转）：

- `/api/search?q=&limit=`：搜索。
- `/api/download/{owner}/{repo}/{skillId}`：技能的全部文件，用来预览。
- `/api/v1/skills/audit/{owner}/{repo}/{skillId}`：5 家扫描方的结论；没有结论时返回 404。
- 总榜和近期热门没有接口，从 `/` 和 `/trending` 页面里嵌的 JSON 读。近期热门的安装量是近期数，不是累计数，skills.sh 自己的说法在 24 小时和一周之间不一致，所以界面写“近期”。

## 决定

1. **放在“添加技能”页**：作为第一个、默认打开的来源“技能市场”，不另开页面。可以看总榜、近期热门，或者搜索（至少 2 个字符，停止输入 300 毫秒后再搜，最多 50 条）。
2. **展开一行先检查再添加**：显示 5 家安全扫描结论、文件列表（脚本单独标出）和渲染后的 SKILL.md。
3. **添加走已有的 GitHub 导入**：按 source（`owner/repo`）和技能名，从 GitHub 仓库的默认分支下载，记录来源，所以检查更新、变体和兼容检查都照常工作。同一个仓库的压缩包只下载一次。skillId 和文件夹名可能不同（例如 `vercel-react-best-practices` 在 `skills/react-best-practices`），按 SKILL.md 的 `name` 找文件夹；同名的有多个时，取不在隐藏目录里、层级最浅的那个。
4. **只显示 GitHub 上的技能**：source 不是 `owner/repo`（比如一个域名）的技能隐藏，因为没法记录来源和更新。
5. **已在共享库的判断**：名字相同且来源是同一个仓库，显示“已在共享库”；名字相同但来源不同，显示“已有同名技能”。两种都不能勾选，免得覆盖共享库里已有的技能。
6. **风险确认**：点添加后先取所选技能的扫描结论。有“未通过”、高风险或严重风险，或者结论取不到时，在页脚问一次，可以“返回检查”或“仍然添加”。
7. **缓存只在内存里**：同一个地址 5 分钟内不重复请求，最多 32 条、2 MB；关掉应用就清空。
8. **出错时说清原因**：后端返回 `market:offline`、`market:rate-limited`、`market:unavailable`、`market:not-found`、`market:board-unreadable`，前端换成对应的提示，并提供重试。

## 不做的

- 不接 ClawHub。
- 不做自己的安全扫描，只展示 skills.sh 收录的结论。
- 不缓存到磁盘。
- 不单独做市场页面。
