# 领域文档

本仓库的布局是 single-context（单一上下文）。本文件规定：工程 skill 探索代码库时，如何使用本仓库的领域文档。

## 探索之前，先读这些

1. 仓库根目录的 `GLOSSARY.md`。
2. 仓库根目录的 `GLOSSARY-MAP.md`（如果存在）。它指向每个上下文各自的 `GLOSSARY.md`。读取与当前主题相关的那些。
3. `docs/adr/`。读取与你要改动的区域相关的 ADR。在 multi-context 仓库里，还要查看 `src/<context>/docs/adr/` 里的上下文级决策。

这些文件不存在时，**直接继续**。不要提示它们缺失。也不要建议预先创建。`/domain-modeling` skill 会在术语或决策真正确定时按需创建它们。进入 `/domain-modeling` 的路径有 2 条：`/grill-with-docs` 和 `/improve-codebase-architecture`。

## 文件结构

Single-context 仓库（多数仓库属于这一类）：

```
/
├── GLOSSARY.md
├── docs/adr/
│   ├── 0001-event-sourced-orders.md
│   └── 0002-postgres-for-write-model.md
└── src/
```

Multi-context 仓库（根目录存在 `GLOSSARY-MAP.md`）：

```
/
├── GLOSSARY-MAP.md
├── docs/adr/                          ← 系统级决策
└── src/
    ├── ordering/
    │   ├── GLOSSARY.md
    │   └── docs/adr/                  ← 该上下文专属的决策
    └── billing/
        ├── GLOSSARY.md
        └── docs/adr/
```

## 使用术语表的词汇

你的输出如果提到领域概念（Issue 标题、重构提案、假设、测试名称），使用 `GLOSSARY.md` 定义的术语。不要改用术语表明确回避的同义词。

你需要的概念还不在术语表里时，这说明 2 种情况之一：你在发明项目不用的语言（请重新考虑），或者确实存在缺口（记下来，交给 `/domain-modeling`）。

## 标记与 ADR 的冲突

你的输出与现有 ADR 矛盾时，要明确指出，不要静默覆盖：

> _Contradicts ADR-0007 (event-sourced orders), but worth reopening because…_
