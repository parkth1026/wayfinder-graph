import { accessKey } from "./api.js";
import { byId, createButton, errorText } from "./dom.js";
import { intentSlot } from "./write-intent.js";
import { openReader } from "./reader.js";
export function wireCreate(ctx, openRepositoryDialog, currentProject) {
    const dialog = byId("createIssueDialog");
    const feedback = byId("createIssueFeedback");
    const draftList = byId("createDraftList");
    const policy = byId("createIssuePolicy");
    const titleInput = byId("createIssueTitleInput");
    const bodyInput = byId("createIssueBodyInput");
    const publish = byId("submitCreateIssue");
    const saveDraft = byId("saveCreateIssueDraft");
    let draftId = null;
    let writing = false;
    let formEpoch = -1;
    let trusted = false;
    let permit = false;
    let requestId = crypto.randomUUID();
    let restored;
    let awaitingReceipt = null;
    let loadSequence = 0;
    const unsaved = new Map();
    function formKey() {
        const access = accessKey(ctx.backendInfo?.accessContext);
        return access && ctx.state.projectId != null ? JSON.stringify([access, String(ctx.state.projectId)]) : null;
    }
    function lockForm() {
        publish.disabled = writing || !permit || !trusted;
        saveDraft.disabled = writing || !trusted;
        titleInput.disabled = bodyInput.disabled = writing;
        draftList.inert = writing;
    }
    async function applyReceipt(op) {
        const epoch = formEpoch;
        awaitingReceipt = null;
        if (op.dispatchState === "draft") {
            draftId = op.operationId;
            requestId = crypto.randomUUID();
            saveDraft.textContent = "另存草稿";
            feedback.textContent = op.error ? "未发布，已保留草稿。" + op.error.message : "已保存本地草稿，未提交到平台。";
        }
        else if (op.remoteOutcome === "succeeded" && op.verificationState === "verified" &&
            op.projectionState === "applied" && op.target.kind === "issue" && op.target.displayNumber) {
            const iid = op.target.displayNumber;
            feedback.textContent = `远端已确认创建 #${iid}`;
            if (draftId === op.operationId || op.clientRequestId.endsWith(requestId)) {
                titleInput.value = bodyInput.value = "";
                requestId = crypto.randomUUID();
                draftId = null;
                saveDraft.textContent = "存为离线草稿";
            }
            const show = dialog.open;
            dialog.close();
            await ctx.refreshWorkspace();
            if (show && epoch === ctx.projectEpoch)
                await openReader(ctx, iid, { mode: "preview" });
        }
        else {
            feedback.textContent = op.error?.message ?? "尚未核实创建结果，请勿重复提交。";
        }
    }
    async function loadDrafts() {
        if (!ctx.state.projectId)
            return;
        const epoch = ctx.projectEpoch;
        const sequence = ++loadSequence;
        const current = () => epoch === ctx.projectEpoch && sequence === loadSequence;
        trusted = false;
        permit = false;
        lockForm();
        draftList.replaceChildren();
        policy.textContent = "正在核对写入权限…";
        try {
            const project = ctx.state.projectId;
            const { capabilities, operations, drafts, accessContext } = await ctx.api.operations(project, AbortSignal.timeout(4000));
            if (!current())
                return;
            const slot = intentSlot(accessContext, project);
            const prior = await slot.load();
            if (!current())
                return;
            restored = prior;
            if (prior) {
                titleInput.value = prior.title ?? "";
                bodyInput.value = prior.body;
                draftId = prior.operationId ?? null;
                requestId = prior.clientRequestId;
                awaitingReceipt = prior.operationId ? { operationId: prior.operationId } : { clientRequestId: requestId };
            }
            if (awaitingReceipt) {
                const receipt = operations.find(op => op.action === "create-issue" &&
                    (op.operationId === awaitingReceipt?.operationId || op.clientRequestId === awaitingReceipt?.clientRequestId));
                if (receipt && !(prior?.operationId && receipt.dispatchState === "draft" && !receipt.error)) {
                    if (prior)
                        await slot.clear(prior.clientRequestId);
                    if (!current())
                        return;
                    restored = undefined;
                    await applyReceipt(receipt);
                }
                else if (prior) {
                    feedback.textContent = "已恢复本机暂存的输入。未查到提交回执，请核对后重试。";
                    const discard = createButton("丢弃暂存", async () => {
                        try {
                            await slot.clear(prior.clientRequestId);
                            if (!current())
                                return;
                            awaitingReceipt = null;
                            restored = undefined;
                            draftId = null;
                            requestId = crypto.randomUUID();
                            titleInput.value = bodyInput.value = "";
                            saveDraft.textContent = "存为离线草稿";
                            feedback.textContent = "已清除本机暂存。";
                            discard.remove();
                        }
                        catch {
                            feedback.textContent = "无法清除暂存，请检查浏览器存储权限。";
                        }
                    });
                    draftList.append(discard);
                }
                if (!current() || !dialog.open)
                    return;
            }
            trusted = true;
            const cap = capabilities?.createIssue;
            permit = cap?.status === "supported";
            policy.textContent = permit
                ? "仅创建标题与正文。请在平台原页设置标签与父单。"
                : (cap?.reason ?? "此连接未开放远端创建。") + " 可保存本地草稿，不自动提交。";
            for (const op of operations) {
                if (op.action !== "create-issue" || !op.blocksTargetWrites)
                    continue;
                permit = false;
                const verify = createButton("核验创建结果", () => void submitCreate("verify", op.operationId));
                draftList.append("有一条创建结果未知。请核对远端，暂时不要重发。", verify);
            }
            if (permit && cap?.authorized === "unknown") {
                policy.prepend((cap.reason || "提交时由平台检查写入权限。") + " ");
            }
            for (const draft of drafts ?? []) {
                if (draft.action !== "create-issue" || !("title" in draft.payload))
                    continue;
                const { title, body } = draft.payload;
                const load = createButton(`载入草稿 · ${title}`, () => {
                    titleInput.value = title ?? "";
                    bodyInput.value = body ?? "";
                    draftId = draft.operationId;
                    feedback.textContent = "已载入草稿。立即创建会提交当前内容，另存会保留原草稿。";
                    saveDraft.textContent = "另存草稿";
                    titleInput.focus();
                });
                draftList.append(load);
            }
        }
        catch {
            if (!current())
                return;
            policy.textContent = "未能核实连接和草稿，已暂停写入。";
            draftList.append(createButton("重新核对", () => void loadDrafts()));
        }
        finally {
            lockForm();
        }
    }
    byId("newIssueButton").onclick = () => {
        if (ctx.state.projectId == null) {
            openRepositoryDialog();
            return;
        }
        if (formEpoch !== ctx.projectEpoch) {
            formEpoch = ctx.projectEpoch;
            awaitingReceipt = null;
            restored = undefined;
            writing = false;
            const key = formKey();
            const input = key ? unsaved.get(key) : undefined;
            titleInput.value = input?.title ?? "";
            bodyInput.value = input?.body ?? "";
            feedback.textContent = input ? "已恢复此项目在当前标签页的输入，尚未提交。" : "";
            draftId = input?.draftId ?? null;
            saveDraft.textContent = draftId ? "另存草稿" : "存为离线草稿";
            requestId = crypto.randomUUID();
        }
        byId("createIssueTarget").textContent =
            `${currentProject()?.path} · ${ctx.backendInfo?.identity?.username ?? ""}`;
        dialog.showModal();
        void loadDrafts();
    };
    async function submitCreate(mode, opId) {
        const project = ctx.state.projectId;
        const epoch = formEpoch;
        if (!project || writing || epoch !== ctx.projectEpoch || !trusted || (mode === "send" && !permit))
            return;
        const title = titleInput.value.trim();
        const body = bodyInput.value;
        if (!title && mode !== "verify") {
            feedback.textContent = "请填写 Issue 标题。";
            return;
        }
        writing = true;
        lockForm();
        feedback.textContent = mode === "save" ? "正在保存…" : "正在核对远端结果…";
        try {
            const operationId = opId ?? (mode === "send" ? draftId : null);
            const clientRequestId = requestId;
            const slot = intentSlot(ctx.backendInfo.accessContext, project);
            if (!opId) {
                try {
                    await slot.save({ clientRequestId, draft: mode === "save", title, body, operationId: operationId ?? undefined }, restored?.clientRequestId);
                }
                catch {
                    feedback.textContent = "本机暂存失败，未发送。请保留输入，并检查浏览器存储权限或其他标签页。";
                    return;
                }
                if (epoch !== ctx.projectEpoch)
                    return;
                feedback.textContent = "已在本机暂存，正在核对操作结果…";
            }
            awaitingReceipt = operationId ? { operationId } : { clientRequestId };
            const res = opId ? await ctx.api.verifyOperation(project, opId)
                : operationId ? await ctx.api.submitDraft(project, operationId, { payload: { title, body } })
                    : await ctx.api.submitCommand(project, {
                        clientRequestId, action: "create-issue", payload: { title, body }, saveAsDraftOnly: mode === "save",
                    });
            if (!opId)
                await slot.clear(clientRequestId);
            if (epoch !== ctx.projectEpoch)
                return;
            restored = undefined;
            await applyReceipt(res.operation);
            if (dialog.open && epoch === ctx.projectEpoch)
                await loadDrafts();
        }
        catch (err) {
            if (epoch !== ctx.projectEpoch)
                return;
            feedback.textContent = errorText(err);
            await loadDrafts();
        }
        finally {
            if (epoch !== ctx.projectEpoch)
                return;
            writing = false;
            lockForm();
        }
    }
    publish.onclick = () => void submitCreate("send");
    saveDraft.onclick = () => void submitCreate("save");
    return (revoked) => {
        const key = formKey();
        if (revoked === "identity")
            unsaved.clear();
        else if (key && revoked)
            unsaved.delete(key);
        else if (key && formEpoch === ctx.projectEpoch) {
            if (!writing && !awaitingReceipt && (titleInput.value || bodyInput.value)) {
                unsaved.set(key, { title: titleInput.value, body: bodyInput.value, draftId });
            }
            else
                unsaved.delete(key);
        }
        titleInput.value = bodyInput.value = feedback.textContent = "";
        draftList.replaceChildren();
        trusted = permit = false;
        lockForm();
    };
}
