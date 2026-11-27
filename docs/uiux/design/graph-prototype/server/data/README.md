# graph-prototype 的锁定数据集

`acceptance/suites/release.mjs` 的 `mock-isolation` 用例读取这里的三个数据集，登记它们的 sha256，
并确认发行包不引用原型 mock 数据。

原型本体（React，依赖 aes-agent 的 `apps/web`）仍在 aes-agent 仓库的 `docs/uiux/design/graph-prototype/`，
没有随 wayfinder-graph 拆出。这里只保留该用例需要的三个文件，内容与 aes-agent dev 分支提交
38babb9649 逐字一致。
