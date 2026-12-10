# 请假演示账号管理与恢复
仅用于独立的请假演示 Supabase 项目。不要在食品项目、共享环境或其他生产库执行。

## 首次设置
1. 在 Authentication → Sign In / Providers 中保留 Email/password，关闭 “Allow new users to sign up”（公开注册）。关闭任何不需要的登录方式。不要把停用账号设为 Ban。
2. 在 SQL Editor 执行 `leave-schema.sql` 一次。脚本是单一事务，对现存同名对象直接报错，不覆盖已有表。不将 leave_internal 添加到 Data API 的 exposed schemas；public 表通过 RLS 仅读取自己的行。
3. Authentication → Users → Add user → Create new user，用该用户的邮箱、密码创建；如果测试不发确认邮件，在工具提供且适当时选 Auto Confirm User。复制 **User UID**，不要复制密码或服务端密钥进代码/聊天。
4. Table Editor → leave_profiles → Insert row：user_id 填 UID；student_name、college、counselor_name 填绑定资料；enabled 打开后才能新建；is_owner 默认 false。唯一站点拥有者可设 true，只放开本人的三项资料自定义，不赋予管理他人账号权限。缺资料时默认不能提交。
5. 以后只切换该行的 enabled。false 仍可用原密码登录、读自己旧记录；true 恢复创建。改姓名等只影响后续新记录。勿删除 Auth 用户或记录。
6. 网页只应使用该项目的公开 URL、publishable key。禁止将 service_role/secret key 放在网页、仓库、浏览器或 Git 日志。

## 存储与恢复边界
新正式记录的文字/资料快照由服务器创建，记录不可由客户端更新。请求 UUID 对每个用户幂等，但停用后即使重复请求也会被拒绝；可用本人历史核实此前是否已成功提交。管理员和创建操作均锁定同一资料行，停用事务完成后下一次创建必须失败；之前已完成的保留。显示在线状态仅辅助界面，不能代替数据库检查。
证明图片和未提交草稿不由本脚本上传；由客户端存于当前用户独立的浏览器空间，图片使用同账号的请求 ID 关联。其他电脑/浏览器和用户清除浏览器存储后，不能保证恢复这些本地图片和草稿；不要将找不到的图片从其他账号或匿名空间补回来。保留旧匿名数据库，默认不展示给登录用户，不会归给首次登录者。
回退：不要删除表或清空 IndexedDB。暂停新建可手动停用账号；保留记录、草稿和 Auth 用户。回退页面应维持登录保护；不要把已废弃的匿名提交页作为正式的回退版本。
## 测试
`leave-regression.sql` 仅可在独立测试项目执行；需要新建测试账号的不是该脚本。它用随机 UUID 造不带凭证的事务内 Auth 测试夹具；所有变更均 ROLLBACK。脚本通过并不等同于真实浏览器联网登录、断网恢复、设备测试通过。
