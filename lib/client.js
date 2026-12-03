/**
 * dsh-plugin-remover — browser half.
 *
 * Hand-written bundle in the module-loader format the shell expects: executing
 * it only registers a factory; the body runs at materialization.
 *
 * Five entries:
 *
 *   * `sidebar.workspaces.session.menu.item` — "删除对话…" on a Session row,
 *     right below the shipped Archive row.
 *   * `plugins.detail.section` — the plugin's own section on its page in
 *     Plugins: the recycle bin, the hidden-conversation list, and the size /
 *     retention settings. This is the surface that reaches *every* deletable
 *     conversation, including the subagent ones the sidebar never renders.
 *   * `shell.overlay` × 3 — the delete dialog, the recycle-bin panel, and the
 *     hidden-conversation panel.
 *
 * Nothing here decides what is deletable. The dialog posts a Session id, the
 * ids of the files the user ticked, and booleans; the Host re-derives the whole
 * plan from the stored logs, so a stale or tampered page cannot widen a delete.
 *
 * Confirmation policy:
 *
 *   * Moving a conversation into the recycle bin is reversible and therefore
 *     has no acknowledgement checkbox: the dialog's primary button does it.
 *   * Emptying the recycle bin, deleting a file or group for good, and the
 *     overflow path ("this deletion cannot fit in the recycle bin") all end in
 *     irreversible loss, and each is gated by an explicit checkbox plus a
 *     danger-coloured button.
 */

window.__ModuleLoader__.load({
  id: 'dsh-plugin-remover',
  factory: (require) => {
    const React = require('react')
    const primitives = require('@deepseek-ai/dsh-client-ui-primitives')

    const {
      Button,
      Checkbox,
      IconChevronDownOutlineRegular,
      IconChevronRightOutlineRegular,
      IconTrashOutlineRegular,
      IconWarningOutlineRegular,
      MenuItemButton,
      Modal,
    } = primitives

    /** Locale namespace; equals the package name by convention. */
    const NS = 'dsh-plugin-remover'

    /** This plugin's Host endpoints, served by the same web server as the page. */
    const API = '/plugins/dsh-plugin-remover/api'

    /** How long a successful purge stays on screen before the page reloads. */
    const RELOAD_DELAY_MS = 1800

    /** How many rows of one file list are rendered at once. */
    const MAX_LISTED = 300

    /** How many refused rows are shown per group before the list is summarised. */
    const MAX_REFUSED_SHOWN = 50

    /**
     * The shipped destructive-button style.
     *
     * Rather than painting a red background inline (which beats the theme's own
     * hover rule and pins a literal foreground that is wrong in light mode), the
     * shipped `dangerButton` pattern re-points the primary Button's two fill
     * tokens at the error colour and keeps `variant="primary"` — so the theme
     * still supplies the foreground and the hover state.
     */
    const DANGER_BUTTON_STYLE = {
      '--dsw-alias-button-primary-fill': 'var(--dsw-alias-state-error-primary)',
      '--dsw-alias-button-primary-hover': 'var(--dsw-alias-state-error-primary)',
    }

    /** Shared row/path styling. */
    const PATH_STYLE = {
      fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
      fontSize: 11,
      lineHeight: 1.5,
      wordBreak: 'break-all',
      minWidth: 0,
    }

    /** The id of the one `<style>` element this plugin puts in the document head. */
    const STYLE_ID = 'dsh-plugin-remover-styles'

    /**
     * The shipped Modal's own limits, worked around from the outside.
     *
     * `Modal` renders `root > dialog > (content > header, body) + footer`, and it
     * accepts only class names — no `style` — so its geometry cannot be changed
     * from JSX. Out of the box the dialog is `width:min(380px,100%)` with no
     * height constraint at all: a body tall enough to list every section pushes
     * the footer off the bottom of the viewport, and since the root neither
     * scrolls nor shrinks, the primary button becomes unreachable. That is
     * exactly what happens the moment one file row is expanded.
     *
     * So: widen the dialog, cap it to the viewport, and turn the content column
     * into the scroller. The dialog is a column flexbox whose two children are
     * `content` (a flex item with `min-height:0`) and `footer`; capping the
     * dialog and letting only `content` scroll keeps the footer pinned in view.
     * `overscroll-behavior` stops a wheel gesture at the end of the list from
     * scrolling the page behind the modal.
     *
     * The 48 px subtracted from the viewport is the modal root's own vertical
     * padding (24 px top and bottom), which the shipped confirmation dialog also
     * subtracts for its own `max-height`; capping to the full viewport height
     * instead would make the dialog overflow that padding and get clipped.
     *
     * The `:first-child` rule pins the header row so the title and the close
     * button stay reachable while scrolling. It is a `>` child of `content` by
     * construction; if a future build inserts a wrapper the rule stops applying
     * and the header merely scrolls instead — it cannot break the dialog.
     *
     * The `:last-child` rule is the mirror image for the footer. Both children of
     * the dialog are flex items with the default `flex-shrink: 1`, so when the
     * dialog hits its cap the footer would be squeezed too and its buttons would
     * be clipped by the dialog's own `overflow: hidden`. Pinning the footer at its
     * natural height leaves the whole shrink to the content column, which scrolls.
     */
    const STYLE_TEXT = `
.${STYLE_ID}-dialog { width: min(720px, calc(100vw - 48px)); max-height: calc(100vh - 48px); }
.${STYLE_ID}-narrow { width: min(600px, calc(100vw - 48px)); }
@supports (height: 100dvh) {
  .${STYLE_ID}-dialog { max-height: calc(100dvh - 48px); }
}
.${STYLE_ID}-content { min-height: 0; overflow-y: auto; overscroll-behavior: contain; }
.${STYLE_ID}-content > :first-child { position: sticky; top: 0; z-index: 1; background: var(--dsw-alias-bg-layer-2); }
.${STYLE_ID}-dialog > :last-child { flex: none; }
.${STYLE_ID}-summary {
  display: grid;
  gap: 4px;
  padding-bottom: 6px;
  margin-bottom: 2px;
  background: var(--dsw-alias-bg-layer-2);
  border-bottom: 1px solid var(--dsw-alias-border-l1);
}
.${STYLE_ID}-section { border-top: 1px solid var(--dsw-alias-border-l1); }
.${STYLE_ID}-section:first-of-type { border-top: none; }
.${STYLE_ID}-section-head {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  min-height: 30px;
  padding: 3px 0;
  border: none;
  background: transparent;
  color: inherit;
  font-size: 13px;
  text-align: left;
  cursor: pointer;
}
.${STYLE_ID}-section-title { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.${STYLE_ID}-section-count {
  flex: none;
  padding: 0 6px;
  border-radius: 8px;
  background: var(--dsw-alias-interactive-bg-hover);
  font-size: 11px;
  color: var(--dsw-alias-label-secondary);
  font-variant-numeric: tabular-nums;
}
.${STYLE_ID}-section-summary { flex: none; font-size: 11px; color: var(--dsw-alias-label-secondary); font-variant-numeric: tabular-nums; }
.${STYLE_ID}-section-body { padding: 0 0 8px 2px; }
.${STYLE_ID}-list { display: grid; gap: 2px; max-height: 150px; overflow-y: auto; padding-right: 4px; }
`

    /** One collapsible block inside the delete dialog. */
    const SECTION_CLASS = `${STYLE_ID}-section`
    /** The delete dialog's always-visible summary/filter bar. */
    const SUMMARY_CLASS = `${STYLE_ID}-summary`
    /** The class names `STYLE_TEXT` defines, for the three dialogs to use. */
    const DIALOG_CLASS = `${STYLE_ID}-dialog`
    const NARROW_DIALOG_CLASS = `${STYLE_ID}-dialog ${STYLE_ID}-narrow`
    const CONTENT_CLASS = `${STYLE_ID}-content`

    /**
     * Every user-facing string, one line per message: `[中文, English]`.
     *
     * The two languages live in one table rather than two parallel objects so a
     * key can never exist in only one of them: adding a string is a single line,
     * and a missing translation is impossible to introduce by forgetting a half.
     * The table is split into the two flat dictionaries `ctx.locale.register`
     * expects at startup, so every `t('key')` call site is unchanged.
     */
    const MESSAGES = {
      'menu.purge': ["删除对话…", "Delete conversation…"],
      'dialog.title': ["删除对话", "Delete conversation"],
      'dialog.subtitle': ["「{title}」", "\"{title}\""],
      'dialog.scanning': ["正在读取该对话的存储与文件…", "Reading this conversation’s storage and files…"],
      'dialog.scanFailed': ["无法读取该对话的删除计划：{reason}", "Could not read the deletion plan: {reason}"],
      'dialog.close': ["关闭", "Close"],
      'dialog.cancel': ["取消", "Cancel"],
      'dialog.cwd': ["工作目录：{path}", "Working directory: {path}"],
      'dialog.noCwd': ["该对话没有记录工作目录。", "This conversation recorded no working directory."],
      'dialog.live': ["该对话正在运行：删除会先停止它，再移动文件。", "This conversation is running: deletion stops it before moving files."],
      'section.record': ["对话文件", "Conversation files"],
      'record.summary': ["{dirs} 个存储目录 · {bytes}", "{dirs} storage directories · {bytes}"],
      'record.none': ["未找到该对话的存储目录（可能已被删除）。", "No storage directory found for this conversation (it may already be gone)."],
      'record.cache': ["投影缓存 {bytes}（随对话文件一起移动）", "Projection cache {bytes} (moved with the conversation files)"],
      'record.cacheNone': ["没有该对话的投影缓存。", "No projection cache for this conversation."],
      'record.workspace': ["所属工作区：「{title}」，恢复时会回到这里。", "Workspace: \"{title}\" — a restore returns the conversation here."],
      'record.toggle': ["同时删除对话本身（日志与投影缓存）", "Also delete the conversation itself (log and projection cache)"],
      'record.toggleHint': ["取消勾选后对话留在列表里，只把下面勾选的文件按这个对话成组放进回收站。", "Unticked, the conversation stays in the list and only the ticked files below go into the bin, grouped under this conversation."],
      'record.kept': ["仅删文件：对话会保留，恢复时文件回到它原来的位置。", "Files only: the conversation is kept, and a restore puts its files back where they were."],
      'record.forcesAttachments': ["保留对话时不能删除它的附件对象，否则对话里的图片会变成死链。", "A kept conversation cannot lose its attachment objects; its images would become dead links."],
      'section.children': ["子代理对话", "Subagent conversations"],
      'children.hint': ["删除父对话后，这些子代理对话也会没有入口；默认一起删除。", "Once the parent is gone these have no entry point left; they are selected by default."],
      'children.running': ["运行中", "running"],
      'children.bytes': ["{bytes}", "{bytes}"],
      'section.artifacts': ["产出的文件", "Files it produced"],
      'artifacts.summary': ["已选 {count} 个 · {bytes}", "{count} selected · {bytes}"],
      'artifacts.none': ["没有扫描到由该对话写入的文件。", "No file written by this conversation was found."],
      'artifacts.more': ["另有 {count} 个文件未在此列出。", "{count} more files are not listed here."],
      'artifacts.refused': ["已跳过 {count} 个条目（原因见下）。", "{count} entries were skipped (reasons below)."],
      'section.folders': ["文件夹", "Folders"],
      'folders.summary': ["已选 {count} 个 · {bytes}", "{count} selected · {bytes}"],
      'folders.warning': ["勾选文件夹会把整个文件夹移入回收站，包括里面没有在上面的列表里列出的文件。只勾选文件夹里的文件，则只删除那个文件。", "Ticking a folder moves the whole folder to the recycle bin, including files that are not listed above. Ticking only a file inside it deletes just that file."],
      'folders.files': ["{count} 个文件 · {bytes}", "{count} files · {bytes}"],
      'folders.extra': ["其中 {count} 个文件未在上面的列表里，勾选会一并删除", "{count} files inside are not listed above and will be taken too"],
      'folders.empty': ["空文件夹", "empty folder"],
      'folders.noFiles': ["这个文件夹里没有该对话写出的文件。", "This folder holds no file written by the conversation."],
      'folders.truncated': ["文件夹太多，只显示了前 200 个。", "Too many folders; only the first 200 are shown."],
      'folders.disabled': ["这个文件夹不支持整目录删除。", "This folder cannot be removed as a whole."],
      'folders.toggle': ["展开或收起文件夹", "Expand or collapse folder"],
      'record.emptyParents': ["删除后清理空的会话项目目录（{count} 个）", "Remove the empty conversation project directories afterwards ({count})"],
      'done.folders': ["已移入 {count} 个文件夹（{bytes}）。", "Moved {count} folders ({bytes})."],
      'done.emptyParents': ["已清理 {count} 个空的会话项目目录。", "Removed {count} empty conversation project directories."],
      'summary.folders': ["连同 {count} 个文件夹", "plus {count} folders"],
      'summary.foldersExtra': ["含 {count} 个未列出的文件", "including {count} unlisted files"],
      'confirm.trashFolders': ["移入回收站（含未列出的文件）", "Move to recycle bin (with unlisted files)"],
      'view.label': ["视图", "View"],
      'view.detailed': ["详细", "Detailed"],
      'view.simple': ["简洁", "Simple"],
      'view.switchHint': ["简洁模式用删除范围挡位一键选择，仍可在详细模式里逐项微调。", "Simple mode picks a deletion scope in one click; switch to Detailed to fine-tune it."],
      'gear.heading': ["删除范围", "Deletion scope"],
      'gear.custom': ["自定义（来自详细模式）", "Custom (from detailed mode)"],
      'gear.customHint': ["当前选择与任何挡位都不完全一致，点一个挡位可以套用它。", "The current selection matches no preset; click one to apply it."],
      'gear.1.name': ["只删对话", "Conversation only"],
      'gear.1.hint': ["移走对话文件、子代理对话与附件，工作目录里的文件一个都不动。", "Moves the conversation files, subagent conversations, and attachments; nothing in the working directory is touched."],
      'gear.2.name': ["对话 + 产出 + 文件夹", "Conversation, produced files, and folders"],
      'gear.2.hint': ["再加上它写出来的文件，以及这些文件所在的文件夹（会连未列出的文件一起带走）。", "Also takes the files it wrote and the folders holding them, including files the plan never listed."],
      'gear.3.name': ["全部", "Everything"],
      'gear.3.hint': ["再加上会话期间变更的文件。这些文件来源不确定，可能包含不是这个对话写的。", "Also takes files that changed while the conversation ran. Their origin is uncertain; some may not be its work."],
      'gear.4.name': ["只删文件（保留对话）", "Files only (keep the conversation)"],
      'gear.4.hint': ["对话本身留在列表里，只把勾选的文件按这个对话成组放进回收站。", "Keeps the conversation and moves only the ticked files into the recycle bin, grouped under it."],
      'gear.willDelete': ["将删除：对话 {dirs} 项 · 子代理 {children} 个 · 文件 {files} 个 · 文件夹 {folders} 个（含 {unlisted} 个未列出）· 附件 {attachments} 个 · 共 {bytes}", "Will delete: {dirs} conversation items · {children} subagent conversations · {files} files · {folders} folders ({unlisted} unlisted files) · {attachments} attachments · {bytes} total"],
      'gear.willKeep': ["将保留对话，只删除 {files} 个文件（{bytes}）。", "Keeps the conversation and deletes {files} files ({bytes})."],
      'gear.showDetails': ["明细", "Details"],
      'gear.referenced': ["另有 {count} 个引用文件，只列出、不删除。", "{count} referenced files are listed but never deleted."],
      'gear.showDetailsHint': ["切到详细模式并展开这一组，可以逐项调整。", "Switch to detailed mode and expand this group to adjust it item by item."],
      'gear.folderWarning': ["文件夹 {count} 个，其中 {unlisted} 个文件不在列表里，勾选会一并删除。", "{count} folders; {unlisted} of their files are not listed and would be taken too."],
      'trash.kind.folder': ["文件夹", "folder"],
      'refused.title': ["已跳过（不会删除）", "Skipped (not deleted)"],
      'refused.more': ["另有 {count} 条未列出。", "{count} more are not listed."],
      'section.referenced': ["引用的文件", "Files it read"],
      'referenced.warning': ["这里只列出、不删除。这些是该对话读过、但没有写过的文件，日志无法区分「它自己刚生成又读回来」和「本来就在这儿」，所以不提供删除。需要清理请直接到资源管理器处理。", "Listed only, never deleted. These files were read but not written by this conversation, and the log cannot tell \"it just generated this and read it back\" from \"this was already here\" — so there is no delete control. Clean them up in Explorer if you want them gone."],
      'referenced.summary': ["{count} 个 · {bytes}", "{count} files · {bytes}"],
      'referenced.none': ["该对话没有读取过文件。", "This conversation read no files."],
      'referenced.more': ["另有 {count} 个文件未在此列出。", "{count} more files are not listed here."],
      'referenced.refused': ["已跳过 {count} 个条目（原因见下）。", "{count} entries were skipped (reasons below)."],
      'section.outside': ["工作目录之外（产出）", "Produced outside the working directory"],
      'outside.warning': ["这些文件是该对话写出来的，但不在它的工作目录里。默认不删除；勾选后会一起进入回收站，恢复时回到原路径。", "This conversation wrote these files, but not inside its working directory. They are unselected by default; ticking one moves it into the recycle bin, and a restore returns it to the same path."],
      'outside.summary': ["已选 {count} 个 · {bytes}", "{count} selected · {bytes}"],
      'section.changed': ["会话期间变更", "Changed during the conversation"],
      'changed.warning': ["这些文件在该对话运行的时间段内被修改过，但日志里没有任何工具调用点名它们，所以无法确认是谁写的。默认不删除；勾选后会一起进入回收站。", "These files changed inside the working directory while this conversation was running, but no tool call in the log names them, so nothing proves who wrote them. They are unselected by default; ticking one moves it into the recycle bin too."],
      'changed.summary': ["已选 {count} 个 · {bytes}", "{count} selected · {bytes}"],
      'changed.none': ["该对话运行期间，工作目录里没有其他文件被修改。", "No other file in the working directory changed while this conversation ran."],
      'changed.more': ["另有 {count} 个文件未在此列出。", "{count} more files are not listed here."],
      'changed.truncated': ["文件太多，只扫描了前 2000 个。", "Too many files: only the first 2000 were scanned."],
      'changed.window': ["时间范围：{start} — {end}", "Window: {start} — {end}"],
      'changed.noWindow': ["会话日志没有时间戳，无法按时间范围扫描。", "The log carries no timestamps, so no time-window scan is possible."],
      'select.all': ["全选", "Select all"],
      'select.none': ["全不选", "Select none"],
      'summary.selection': ["将删除：对话 {dirs} 项 · 子代理 {children} 个 · 文件 {files} 个（{bytes}）", "Will delete: {dirs} conversation items · {children} subagent conversations · {files} files ({bytes})"],
      'summary.kept': ["仅删文件：文件 {files} 个（{bytes}），对话保留", "Files only: {files} files ({bytes}); the conversation is kept"],
      'summary.expandAll': ["全部展开", "Expand all"],
      'summary.collapseAll': ["全部收起", "Collapse all"],
      'summary.none': ["当前没有勾选任何内容。", "Nothing is ticked."],
      'search.placeholder': ["按路径筛选…", "Filter by path…"],
      'search.none': ["没有匹配的文件。", "No matching file."],
      'detail.button': ["详细信息", "Details"],
      'detail.dir': ["来源目录", "Source directory"],
      'detail.path': ["完整路径", "Full path"],
      'detail.size': ["大小", "Size"],
      'detail.sources': ["来源对话", "From"],
      'detail.written': ["写入方式", "Written by"],
      'detail.read': ["读取方式", "Read by"],
      'detail.changed': ["来源不确定（按修改时间推断）", "Unknown source (inferred from modification time)"],
      'detail.parent': ["父对话", "parent"],
      'detail.subagent': ["子代理", "subagent"],
      'section.attachments': ["附件对象", "Attachment objects"],
      'attachments.summary': ["该对话引用了 {count} 个附件对象；无其他对话引用的会一起删除。", "This conversation references {count} attachment objects; those no other conversation references are removed too."],
      'attachments.none': ["该对话没有引用附件。", "This conversation references no attachments."],
      'attachments.nameless': ["另有 {count} 个附件没有记录文件名。", "{count} more attachments have no recorded file name."],
      'attachments.mirrors': ["其中 {count} 个与上面的文件是同一份内容，已并入那一行；删文件时会一并带走。", "{count} of them are the same bytes as a file listed above and are folded into that row; deleting the file takes the copy with it."],
      'detail.mirror': ["附件库副本", "Attachment-store copy"],
      'detail.mirrorHint': ["附件库里存着同一份内容（{path}）。删除这个文件时，如果对话本身也删除，这份副本会一起走。", "The attachment store holds the same bytes ({path}). Deleting this file removes that copy too when the conversation itself is deleted."],
      'done.mirrors': ["已连带删除 {count} 个附件库副本。", "Also removed {count} attachment-store copies."],
      'trash.summary': ["回收站已用 {used} / {cap}，保留 {days} 天。", "Recycle bin {used} / {cap}, kept {days} days."],
      'trash.summaryUnlimited': ["回收站已用 {used}，容量与保留时间未设上限。", "Recycle bin {used}; no size or retention limit."],
      'confirm.trash': ["移入回收站", "Move to recycle bin"],
      'confirm.deleting': ["正在移入回收站…", "Moving to recycle bin…"],
      'confirm.recoverHint': ["删除后可在「插件 → 对话移除与回收站 → 回收站」中恢复。", "Restore it later under Plugins → Conversation remover and recycle bin → Recycle bin."],
      'failed': ["操作失败：{reason}", "Failed: {reason}"],
      'done.title': ["已删除", "Deleted"],
      'done.record': ["已移入 {dirs} 个存储目录（{bytes}）。", "Moved {dirs} storage directories ({bytes}) to the recycle bin."],
      'done.children': ["已连带 {count} 个子代理对话。", "Included {count} subagent conversations."],
      'done.cache': ["已移入投影缓存（{bytes}）。", "Moved the projection cache ({bytes})."],
      'done.artifacts': ["已移入 {count} 个产出文件（{bytes}）。", "Moved {count} produced files ({bytes})."],
      'done.changed': ["已移入 {count} 个会话期间变更的文件（{bytes}）。", "Moved {count} files that changed during the conversation ({bytes})."],
      'done.attachments': ["已移入 {count} 个附件路径。", "Moved {count} attachment paths."],
      'done.trash': ["都放在回收站里，可以随时恢复。", "Everything is in the recycle bin and can be restored."],
      'done.direct': ["已永久删除，无法恢复。", "Permanently deleted; this cannot be undone."],
      'done.errors': ["有 {count} 项未能处理，详见下方。", "{count} items could not be handled; see below."],
      'done.reload': ["页面将在 {seconds} 秒后重新加载以刷新列表。", "The page reloads in {seconds}s to refresh the list."],
      'done.reloadNow': ["立即重新加载", "Reload now"],
      'overflow.title': ["回收站放不下这次删除", "The recycle bin cannot hold this deletion"],
      'overflow.body': ["本次要移入 {incoming}，但回收站上限是 {cap}（当前已用 {used}）。", "This deletion would move {incoming}, but the recycle-bin cap is {cap} (currently {used})."],
      'overflow.onlyPurge': ["即使清空回收站也放不下，只能永久删除。", "Even an emptied recycle bin could not hold it, so only permanent deletion is possible."],
      'overflow.option.purge': ["永久删除本次内容", "Delete this permanently"],
      'overflow.option.purgeHint': ["不经过回收站，删除后无法恢复。", "Skips the recycle bin; this cannot be undone."],
      'overflow.option.empty': ["先清空回收站，再重试", "Empty the recycle bin, then retry"],
      'overflow.option.emptyHint': ["回收站里现有的内容会被永久删除，然后本次删除照常进入回收站。", "What the recycle bin holds now is deleted for good, then this deletion is stored as usual."],
      'overflow.ack': ["我已知晓：永久删除后无法恢复", "I understand permanent deletion cannot be undone"],
      'overflow.confirm.purge': ["永久删除", "Delete permanently"],
      'overflow.confirm.empty': ["清空回收站并重试", "Empty and retry"],
      'trash.title': ["回收站", "Recycle bin"],
      'trash.description': ["每次删除的对话文件与产出文件都存在同一组里，可以整组或单个恢复。", "One group per deletion, holding its conversation files and produced files; restore a whole group or a single file."],
      'trash.loading': ["正在读取回收站…", "Reading the recycle bin…"],
      'trash.failed': ["无法读取回收站：{reason}", "Could not read the recycle bin: {reason}"],
      'trash.empty': ["回收站是空的。", "The recycle bin is empty."],
      'trash.group.meta': ["{count} 项 · 删除于 {date}", "{count} items · deleted {date}"],
      'trash.group.expires': ["{date} 自动清除", "cleared automatically {date}"],
      'trash.group.never': ["不会自动清除", "never cleared automatically"],
      'trash.roles': ["会话文件 {record} · 该会话产生的文件 {file}", "conversation files {record} · files it produced {file}"],
      'trash.filesOnly': ["仅文件（对话已保留）", "files only (the conversation was kept)"],
      'trash.conversationGone': ["含对话本身", "includes the conversation itself"],
      'trash.producedBy': ["由「{title}」产生", "produced by \"{title}\""],
      'trash.selection': ["已选 {groups} 组 / {items} 项 · {bytes}", "{groups} groups / {items} items selected · {bytes}"],
      'trash.selectAll': ["全选", "Select all"],
      'trash.selectNone': ["全不选", "Select none"],
      'trash.restoreSelection': ["恢复所选", "Restore selection"],
      'trash.deleteSelection': ["永久删除所选", "Delete selection permanently"],
      'trash.confirmBodySelection': ["永久删除所选内容？共 {groups} 组 / {items} 项，{bytes}，无法恢复。", "Permanently delete the selection? It holds {groups} groups / {items} items, {bytes}, and cannot be recovered."],
      'trash.restoreSummary': ["已恢复 {count} 项，涉及 {sessions} 个对话。", "Restored {count} items across {sessions} conversations."],
      'trash.restoreKeptOnly': ["已恢复 {count} 个文件（对话本来就没删）。", "Restored {count} files (the conversation was never deleted)."],
      'trash.workspaceReattached': ["「{title}」已回到工作区「{workspace}」。", "\"{title}\" is back in the workspace \"{workspace}\"."],
      'trash.workspaceCreated': ["「{title}」已回到原目录，并重建了工作区「{workspace}」。", "\"{title}\" went back to its directory and the workspace \"{workspace}\" was recreated."],
      'trash.workspaceUngrouped': ["「{title}」已恢复，但{reason}。", "\"{title}\" is restored, but {reason}."],
      'trash.workspaceSubagent': ["「{title}」是子代理对话，不进工作区列表。", "\"{title}\" is a subagent conversation, so it stays out of the workspace list."],
      'trash.restore': ["恢复", "Restore"],
      'trash.delete': ["永久删除", "Delete permanently"],
      'trash.refresh': ["刷新", "Refresh"],
      'trash.close': ["关闭", "Close"],
      'trash.used': ["已用 {used} / {cap}", "{used} / {cap} used"],
      'trash.usedUnlimited': ["已用 {used}（不限容量）", "{used} used (no cap)"],
      'trash.emptyAll': ["清空回收站", "Empty the recycle bin"],
      'trash.settings': ["设置", "Settings"],
      'trash.retention': ["保留天数", "Keep for (days)"],
      'trash.retentionHint': ["超过天数自动清除；0 表示不自动清除。", "Groups older than this are cleared automatically; 0 never clears."],
      'trash.maxBytes': ["容量上限（MB）", "Size cap (MB)"],
      'trash.maxBytesHint': ["超过上限时删除会先询问；0 表示不限。", "A deletion over the cap asks first; 0 means no cap."],
      'trash.save': ["保存设置", "Save settings"],
      'trash.saved': ["已保存。", "Saved."],
      'trash.confirmTitle': ["永久删除", "Delete permanently"],
      'trash.confirmBodyAll': ["永久删除回收站里的全部内容？回收站会清空，无法恢复。", "Permanently delete everything in the recycle bin? It is emptied and cannot be recovered."],
      'trash.confirmBodyGroup': ["永久删除这一组内容？该组共 {count} 项，无法恢复。", "Permanently delete this group? It holds {count} items and cannot be recovered."],
      'trash.confirmBodyRow': ["永久删除这一项？无法恢复。", "Permanently delete this file? It cannot be recovered."],
      'trash.confirmAck': ["我已知晓：永久删除后无法恢复", "I understand permanent deletion cannot be undone"],
      'trash.confirmed': ["已永久删除。", "Permanently deleted."],
      'trash.truncated': ["另有 {count} 组未在此列出。", "{count} more groups are not listed here."],
      'trash.overCapacity': ["回收站已超过容量上限（{used} / {cap}），请清空或调高上限。", "The recycle bin is over its cap ({used} / {cap}); empty it or raise the cap."],
      'trash.kind.store': ["对话文件", "conversation files"],
      'trash.kind.cache': ["投影缓存", "projection cache"],
      'trash.kind.artifact': ["产出文件", "produced file"],
      'trash.kind.referenced': ["引用文件", "referenced file"],
      'trash.kind.changed': ["会话期间变更", "changed during the conversation"],
      'trash.kind.attachment': ["附件对象", "attachment object"],
      'hidden.title': ["隐藏的子代理对话", "Hidden subagent conversations"],
      'hidden.description': ["子代理对话不会出现在侧栏，这里列出全部；删除会进入回收站。", "Subagent conversations never appear in the sidebar; this lists every one. Deleting moves them to the recycle bin."],
      'hidden.loading': ["正在读取子代理对话…", "Reading subagent conversations…"],
      'hidden.failed': ["无法读取子代理对话：{reason}", "Could not read subagent conversations: {reason}"],
      'hidden.none': ["没有隐藏的子代理对话。", "No hidden subagent conversations."],
      'hidden.count': ["{count} 个隐藏子代理对话", "{count} hidden subagent conversations"],
      'hidden.orphan': ["父对话已删除", "parent already deleted"],
      'hidden.parent': ["父对话「{title}」", "parent \"{title}\""],
      'hidden.running': ["运行中", "running"],
      'hidden.bytes': ["{bytes}", "{bytes}"],
      'hidden.delete': ["删除", "Delete"],
      'hidden.deleteRow': ["删除「{title}」", "Delete \"{title}\""],
      'hidden.refresh': ["刷新", "Refresh"],
      'hidden.close': ["关闭", "Close"],
      'hidden.truncated': ["另有 {count} 个未在此列出。", "{count} more are not listed here."],
      'panel.title': ["对话移除与回收站", "Conversation remover and recycle bin"],
      'panel.hint': ["一次性清掉对话本身、它的子代理、它产出的文件，或把它们先放进回收站。", "Remove a conversation together with its subagents and the files it produced — or park them in the recycle bin first."],
      'panel.trash': ["回收站", "Recycle bin"],
      'panel.trashValue': ["{count} 组 · {bytes}", "{count} groups · {bytes}"],
      'panel.trashEmpty': ["空的", "empty"],
      'panel.hidden': ["隐藏的子代理对话", "Hidden subagent conversations"],
      'panel.hiddenValue': ["{count} 个", "{count}"],
      'panel.settings': ["回收站设置", "Recycle-bin settings"],
      'panel.settingsValue': ["保留 {days} 天 · 上限 {cap}", "kept {days} days · cap {cap}"],
      'panel.settingsValueUnlimited': ["未设上限", "no cap"],
      'panel.open': ["打开", "Open"],
      'panel.refresh': ["刷新", "Refresh"],
      'panel.loading': ["正在读取…", "Reading…"],
      'panel.failed': ["读取失败：{reason}", "Could not read: {reason}"],
      'panel.overflow': ["回收站已超过容量上限。", "The recycle bin is over its cap."],
      'panel.showInSidebar': ["在侧边栏显示回收站入口", "Show a recycle-bin entry in the sidebar"],
      'panel.showInSidebarHint': ["入口出现在侧边栏右下角、设置行上方；关掉后仍可从这里打开回收站。", "The entry sits at the foot of the sidebar, above Settings; switching it off still leaves the recycle bin reachable from here."],
      'panel.dialogView': ["删除对话框默认视图", "Default delete-dialog view"],
      'panel.dialogViewHint': ["「简洁」打开时直接显示删除范围挡位；「详细」是逐项勾选的老样子。", "\"Simple\" opens on the deletion-scope presets; \"Detailed\" is the item-by-item view."],
      'panel.dialogGear': ["简洁模式的默认挡位", "Default scope preset for simple mode"],
      'panel.dialogGearHint': ["只在对话框直接以简洁模式打开时生效。换挡不会改变当前选择。", "Applies only when the dialog opens in simple mode. Changing it never rewrites a selection."],
      'foot.trash': ["回收站", "Recycle bin"],
    }

    /** The two flat dictionaries the locale service takes. */
    const ZH = {}
    const EN = {}
    for (const [key, pair] of Object.entries(MESSAGES)) {
      ZH[key] = pair[0]
      EN[key] = pair[1]
    }

    /** Human-readable byte size. */
    function formatBytes(bytes) {
      const value = typeof bytes === 'number' && Number.isFinite(bytes) ? bytes : 0
      if (value < 1024) return `${String(value)} B`
      const units = ['KB', 'MB', 'GB', 'TB']
      let size = value / 1024
      let unit = 0
      while (size >= 1024 && unit < units.length - 1) {
        size /= 1024
        unit += 1
      }
      return `${size >= 10 ? size.toFixed(0) : size.toFixed(1)} ${units[unit]}`
    }

    /** A date the user can read, in their own locale. */
    function formatDate(value) {
      if (typeof value !== 'number' || !Number.isFinite(value)) return '—'
      try {
        return new Date(value).toLocaleString()
      } catch {
        return '—'
      }
    }

    /** Interpolate `{name}` placeholders. */
    function format(template, values) {
      return String(template).replace(/\{(\w+)\}/g, (match, key) => (
        Object.prototype.hasOwnProperty.call(values, key) ? String(values[key]) : match
      ))
    }

    /** One cancelable request to a Host endpoint. */
    async function callHost(path, body) {
      const response = await fetch(`${API}${path}`, {
        method: 'POST',
        // The marker header identifies this plugin's own page to the Host route;
        // a cross-origin page cannot set it without a preflight the server does
        // not answer.
        headers: { 'content-type': 'application/json', 'x-dsh-plugin-remover': '1' },
        body: JSON.stringify(body ?? {}),
      })
      let payload = null
      try {
        payload = await response.json()
      } catch {
        payload = null
      }
      if (!response.ok || payload === null || payload.ok !== true) {
        const reason = payload?.error ?? `${response.status} ${response.statusText}`
        const failure = new Error(String(reason))
        // The caller has to tell an ordinary failure from "the recycle bin
        // cannot hold this", which is a question rather than an error.
        failure.code = payload?.code
        failure.payload = payload
        throw failure
      }
      return payload
    }

    /**
     * The one piece of shared state: which Session the delete dialog is open for.
     * Module-local rather than a Cordis service, because both entries are
     * registered by this same plugin and nothing else reads it.
     */
    function createStore() {
      let value = null
      // A clock is not a usable key: two opens in the same millisecond would
      // produce the same nonce, so the fresh dialog would not remount and would
      // inherit the previous open's rows and errors.
      let sequence = 0
      const listeners = new Set()
      return {
        getSnapshot: () => value,
        subscribe(listener) {
          listeners.add(listener)
          return () => { listeners.delete(listener) }
        },
        open(request) {
          sequence += 1
          value = request === undefined ? { nonce: sequence } : { ...request, nonce: sequence }
          for (const listener of [...listeners]) listener()
        },
        close() {
          value = null
          for (const listener of [...listeners]) listener()
        },
      }
    }

    /**
     * A lazily loaded snapshot of one Host read, shared by the sidebar entry and
     * the plugin page.
     *
     * Both surfaces have to agree on whether the sidebar entry is shown, and the
     * sidebar entry exists on every page — so it cannot be given the answer by
     * whoever happens to have loaded the plugin page. The first subscriber
     * triggers the read; later ones share it. A failed read keeps the last good
     * value rather than blanking the surface.
     */
    function createResource(load) {
      let snapshot = { status: 'idle', value: null }
      let started = false
      const listeners = new Set()
      const emit = () => { for (const listener of [...listeners]) listener() }
      const set = (next) => {
        snapshot = next
        emit()
      }
      const refresh = () => {
        if (snapshot.status === 'loading') return
        set({ status: 'loading', value: snapshot.value })
        load()
          .then(value => { set({ status: 'ready', value }) })
          .catch(() => { set({ status: 'failed', value: snapshot.value }) })
      }
      return {
        getSnapshot: () => snapshot,
        subscribe(listener) {
          listeners.add(listener)
          if (!started) {
            started = true
            refresh()
          }
          return () => { listeners.delete(listener) }
        },
        /** Publish a value the caller already has, so both surfaces update at once. */
        set: (value) => { set({ status: 'ready', value }) },
        refresh,
      }
    }

    /** Small muted line. */
    function hint(key, text) {
      return React.createElement('p', {
        key,
        style: { margin: '4px 0', fontSize: 12, color: 'var(--dsw-alias-label-secondary)' },
      }, text)
    }

    /** One scrollable monospace path list. */
    function pathList(key, paths) {
      return React.createElement('div', {
        key,
        style: {
          maxHeight: 150,
          overflowY: 'auto',
          margin: '6px 0 2px',
          padding: '6px 8px',
          borderRadius: 6,
          background: 'var(--dsw-alias-bg-layer-2)',
          border: '1px solid var(--dsw-alias-border-l1)',
          ...PATH_STYLE,
        },
      }, paths.map((path, index) => React.createElement('div', { key: `${index}:${path}` }, path)))
    }

    /**
     * The refused rows of one group, each with the reason it will not be deleted.
     *
     * A count alone is useless: "3 entries were skipped" does not tell a reader
     * whether the file is missing (nothing to do) or inside the Windows directory
     * (never touching it) or simply outside the workspace (tick it below). The
     * reason is the whole message, so it is printed next to the path.
     *
     * @param key - row identity.
     * @param refused - `{path, reason}` rows from the Host.
     * @param total - how many were refused before the Host capped the list.
     * @param t - translator.
     */
    function refusedList(key, refused, total, t) {
      const shown = refused.slice(0, MAX_REFUSED_SHOWN)
      return React.createElement('div', { key, style: { marginTop: 4 } }, [
        React.createElement('div', {
          key: 'title',
          style: { fontSize: 11, color: 'var(--dsw-alias-label-secondary)', marginBottom: 2 },
        }, t('refused.title')),
        React.createElement('div', {
          key: 'rows',
          style: {
            maxHeight: 120,
            overflowY: 'auto',
            padding: '4px 8px',
            borderRadius: 6,
            background: 'var(--dsw-alias-bg-layer-2)',
            border: '1px solid var(--dsw-alias-border-l1)',
            fontSize: 11,
            color: 'var(--dsw-alias-label-secondary)',
            wordBreak: 'break-all',
          },
        }, shown.map((row, index) => React.createElement('div', { key: `${index}:${row.path}` },
          `${row.path} — ${row.reason}`))),
        total > shown.length
          ? React.createElement('div', {
            key: 'more',
            style: { marginTop: 2, fontSize: 11, color: 'var(--dsw-alias-label-secondary)' },
          }, format(t('refused.more'), { count: total - shown.length }))
          : null,
      ])
    }

    /** A plain heading inside a dialog body, for the panels that have no sections. */
    function section(key, title) {
      return React.createElement('h3', {
        key,
        style: { margin: '12px 0 2px', fontSize: 13 },
      }, title)
    }

    /**
     * One collapsible block of the delete dialog.
     *
     * The dialog used to stack six headings and six always-open lists, which is
     * why it felt enormous: every list had its own scrollbar and the footer sat
     * below a wall of rows. Collapsing each group into a single header line that
     * carries the count and the summary keeps the whole decision — what is about
     * to go, how much of it, and the button — within one screen, while a group
     * that needs review is one click away.
     *
     * The header is a `<button>` rather than a clickable div so it is reachable
     * and operable by keyboard for free, and `aria-expanded`/`aria-controls` make
     * the collapsed state available to a screen reader rather than only visually.
     *
     * @param props - identity, heading, badges, expansion state, and the body.
     */
    function Section({ id, title, count, summary, warning, expanded, onToggle, children }) {
      return React.createElement('section', { className: SECTION_CLASS }, [
        React.createElement('button', {
          key: 'head',
          type: 'button',
          className: `${STYLE_ID}-section-head`,
          'aria-expanded': expanded,
          'aria-controls': `${id}-body`,
          onClick: onToggle,
        }, [
          React.createElement(expanded ? IconChevronDownOutlineRegular : IconChevronRightOutlineRegular, { key: 'chev', size: 14 }),
          React.createElement('span', { key: 'title', className: `${STYLE_ID}-section-title` }, title),
          count === null || count === undefined
            ? null
            : React.createElement('span', { key: 'count', className: `${STYLE_ID}-section-count` }, String(count)),
          summary === null || summary === undefined
            ? null
            : React.createElement('span', { key: 'summary', className: `${STYLE_ID}-section-summary` }, summary),
        ]),
        expanded
          ? React.createElement('div', { key: 'body', id: `${id}-body`, className: `${STYLE_ID}-section-body` }, [
            warning === undefined || warning === null ? null : warning,
            ...children,
          ])
          : null,
      ])
    }


    /** A row of controls above a file list. */
    function toolbar(key, children) {
      return React.createElement('div', {
        key,
        style: { display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap', margin: '4px 0 6px' },
      }, children)
    }

    /** One flat secondary button with a small size and no border. */
    function tinyButton(key, label, onClick, extra) {
      return React.createElement(Button, {
        key,
        variant: 'outline',
        size: 'sm',
        onClick,
        ...extra ?? {},
      }, label)
    }

    /**
     * The per-file details panel.
     *
     * The single fact that makes a generated file recognizable is where it came
     * from, so the source directory leads; the full path, size, and the
     * conversations that wrote or read it follow. It is an inline panel rather
     * than a nested modal: a modal inside a modal steals the focus trap, and the
     * list is exactly what the user is comparing against.
     *
     * @param props - the row, its kind, and the translator.
     */
    function FileDetail({ row, kind, t }) {
      const pairs = []
      pairs.push([t('detail.dir'), row.dir ?? '—'])
      pairs.push([t('detail.path'), row.path ?? row.originalPath ?? row.displayPath ?? '—'])
      pairs.push([t('detail.size'), formatBytes(row.bytes)])
      const sources = Array.isArray(row.sources) ? row.sources : []
      const roleLabel = kind === 'referenced' ? t('detail.read') : t('detail.written')
      const sourceLines = sources.map((source, index) => {
        const label = source.title ?? source.sessionId
        const role = source.origin === 'subagent' ? t('detail.subagent') : t('detail.parent')
        const tools = Array.isArray(source.tools) && source.tools.length > 0
          ? ` · ${roleLabel} ${source.tools.join(' / ')} ×${String(source.ops ?? 1)}`
          : ''
        return React.createElement('div', { key: `${index}:${source.sessionId}` }, `「${label}」(${role})${tools}`)
      })
      // A changed-file row has no provenance to show: the whole point of that
      // group is that the log cannot attribute it. Saying "unknown" beats an
      // empty list that reads like a loading failure.
      if (kind === 'changed' && sourceLines.length === 0) {
        sourceLines.push(React.createElement('div', { key: 'unknown' }, t('detail.changed')))
      }
      const body = []
      body.push(React.createElement('dl', {
        key: 'grid',
        style: {
          display: 'grid',
          gridTemplateColumns: 'auto minmax(0, 1fr)',
          gap: '2px 10px',
          margin: 0,
          fontSize: 11,
        },
      }, pairs.flatMap(([label, value], index) => [
        React.createElement('dt', {
          key: `k${String(index)}`,
          style: { color: 'var(--dsw-alias-label-secondary)', whiteSpace: 'nowrap' },
        }, label),
        React.createElement('dd', { key: `v${String(index)}`, style: { margin: 0, ...PATH_STYLE } }, String(value)),
      ])))
      if (sourceLines.length > 0) {
        body.push(React.createElement('div', {
          key: 'sources',
          style: { marginTop: 6, fontSize: 11, color: 'var(--dsw-alias-label-secondary)', wordBreak: 'break-word' },
        }, [
          React.createElement('div', { key: 'label', style: { marginBottom: 1 } }, t('detail.sources')),
          ...sourceLines,
        ]))
      }
      // The same bytes also live in the attachment store. Saying so here is what
      // stops the same picture from looking like two unrelated files: the store
      // copy has no useful name, so without this row it reads as a duplicate the
      // reader has to keep or delete separately.
      if (typeof row.mirrorAttachment === 'string' && row.mirrorAttachment !== '') {
        body.push(React.createElement('div', {
          key: 'mirror',
          style: { marginTop: 6, fontSize: 11, color: 'var(--dsw-alias-label-secondary)', wordBreak: 'break-all' },
        }, [
          React.createElement('div', { key: 'label', style: { marginBottom: 1 } }, t('detail.mirror')),
          React.createElement('div', { key: 'text' }, format(t('detail.mirrorHint'), { path: row.mirrorAttachment })),
        ]))
      }
      return React.createElement('div', {
        style: {
          gridColumn: '1 / -1',
          marginTop: 4,
          padding: '6px 8px',
          borderRadius: 6,
          background: 'var(--dsw-alias-bg-layer-2)',
          border: '1px solid var(--dsw-alias-border-l1)',
        },
      }, body)
    }

    /**
     * One selectable file row with a details toggle.
     *
     * `readOnly` drops the checkbox entirely. A read-only row is still a real row
     * — same path, same size, same detail panel — because the point of listing a
     * referenced file is that the reader can see the conversation's footprint.
     * What it must not do is offer a control that cannot act: a checkbox that
     * silently does nothing is worse than no checkbox.
     *
     * @param props - selection state, the row, the open set, and the callbacks.
     */
    function FileRow({ row, kind, checked, onToggle, open, onToggleDetail, t, idPrefix, readOnly, disabled }) {
      const panelId = `${idPrefix}-detail-${row.id}`
      const locked = readOnly === true
      const off = disabled === true
      return React.createElement(React.Fragment, null, [
        React.createElement('div', {
          key: 'row',
          style: {
            display: 'grid',
            gridTemplateColumns: locked ? 'minmax(0, 1fr) auto auto' : '18px minmax(0, 1fr) auto auto',
            gap: 8,
            alignItems: 'center',
            padding: '3px 4px',
            borderRadius: 5,
            opacity: off ? 0.65 : 1,
          },
        }, [
          locked
            ? null
            : React.createElement('input', {
              key: 'check',
              type: 'checkbox',
              checked,
              disabled: off,
              onChange: onToggle,
              'aria-label': row.displayPath ?? row.originalPath,
              style: { margin: 0 },
            }),
          React.createElement('span', {
            key: 'path',
            style: { ...PATH_STYLE, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
            title: row.displayPath ?? row.originalPath,
          }, row.displayPath ?? row.originalPath ?? ''),
          React.createElement('span', {
            key: 'bytes',
            style: { fontSize: 11, color: 'var(--dsw-alias-label-secondary)', whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' },
          }, formatBytes(row.bytes)),
          React.createElement(Button, {
            key: 'detail',
            variant: 'outline',
            size: 'sm',
            'aria-expanded': open,
            'aria-controls': panelId,
            // The label never changes: a toggle that renames itself makes the
            // accessible name flicker between two states for no benefit.
            'aria-label': `${t('detail.button')} ${row.displayPath ?? row.originalPath ?? ''}`,
            onClick: onToggleDetail,
          }, t('detail.button')),
        ]),
        open
          ? React.createElement('div', { key: 'detail', id: panelId }, React.createElement(FileDetail, { row, kind, t }))
          : null,
      ])
    }

    /**
     * One selectable folder row with its files nested underneath.
     *
     * A folder is a different decision from a file: ticking it moves the whole
     * subtree, including anything inside it that the plan never listed. The row
     * therefore states the real file count and, when the plan knows fewer files
     * than the disk holds, says in the warning colour how many extra entries the
     * tick would take. A folder this plugin cannot move safely (a link inside it,
     * too many entries, a refused location) renders with its checkbox disabled
     * and the reason where the count would be — never as a tick that silently
     * does nothing.
     *
     * @param props - the row, its selection state, the expansion state, and the
     *   nested file rows to show when expanded.
     */
    function FolderRow({ row, checked, onToggle, open, onToggleOpen, t, children }) {
      const off = row.deletable === false
      const indent = Math.max(0, (Number(row.depth) || 1) - 1) * 14
      const extra = !off && typeof row.files === 'number' && typeof row.listed === 'number'
        && row.files > row.listed
      const summary = typeof row.files === 'number'
        ? format(t('folders.files'), { count: row.files, bytes: formatBytes(row.bytes ?? 0) })
        : formatBytes(row.bytes ?? 0)
      const label = `${row.relative ?? row.name ?? row.path}${row.empty === true ? ` · ${t('folders.empty')}` : ''}`
      return React.createElement(React.Fragment, null, [
        React.createElement('div', {
          key: 'row',
          style: {
            display: 'grid',
            gridTemplateColumns: '18px 18px minmax(0, 1fr) auto',
            gap: 8,
            alignItems: 'center',
            padding: `3px 4px 3px ${String(4 + indent)}px`,
            borderRadius: 5,
            opacity: off ? 0.65 : 1,
          },
        }, [
          React.createElement('input', {
            key: 'check',
            type: 'checkbox',
            checked,
            disabled: off,
            onChange: onToggle,
            'aria-label': row.path,
            style: { margin: 0 },
          }),
          React.createElement('button', {
            key: 'chev',
            type: 'button',
            'aria-expanded': open === true,
            'aria-label': `${t('folders.toggle')} ${row.path}`,
            onClick: onToggleOpen,
            style: {
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              width: 18,
              height: 18,
              padding: 0,
              border: 'none',
              background: 'transparent',
              color: 'inherit',
              cursor: 'pointer',
            },
          }, React.createElement(open === true ? IconChevronDownOutlineRegular : IconChevronRightOutlineRegular, { size: 13 })),
          React.createElement('span', {
            key: 'name',
            style: { ...PATH_STYLE, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
            title: row.path,
          }, label),
          React.createElement('span', {
            key: 'size',
            style: {
              fontSize: 11,
              color: 'var(--dsw-alias-label-secondary)',
              whiteSpace: 'nowrap',
              fontVariantNumeric: 'tabular-nums',
            },
          }, summary),
        ]),
        off || extra
          ? React.createElement('div', {
            key: 'warn',
            style: {
              marginLeft: 30 + indent,
              fontSize: 11,
              color: off ? 'var(--dsw-alias-label-secondary)' : 'var(--dsw-alias-state-warn-primary)',
            },
          }, off ? (row.reason ?? t('folders.disabled')) : format(t('folders.extra'), { count: row.files - row.listed }))
          : null,
        open === true && children !== undefined ? children : null,
      ])
    }

    /**
     * One checkbox-and-label line.
     * @param props - the checked state, the label, the change handler, and an
     *   optional disabled state for a checkbox whose effect the Host refuses.
     */
    function checkLine({ key, checked, onChange, label, hintText, disabled }) {      const off = disabled === true
      return React.createElement('label', {
        key,
        style: {
          display: 'grid',
          gridTemplateColumns: '18px minmax(0, 1fr)',
          gap: 8,
          alignItems: 'start',
          cursor: off ? 'not-allowed' : 'pointer',
          opacity: off ? 0.6 : 1,
          padding: '3px 0',
        },
      }, [
        React.createElement('input', {
          key: 'c',
          type: 'checkbox',
          checked,
          disabled: off,
          onChange,
          style: { marginTop: 3 },
        }),
        React.createElement('span', { key: 't' }, [
          React.createElement('span', { key: 'l', style: { display: 'block', fontSize: 12 } }, label),
          hintText === undefined
            ? null
            : React.createElement('span', {
              key: 'h',
              style: { display: 'block', fontSize: 11, color: 'var(--dsw-alias-label-secondary)' },
            }, hintText),
        ]),
      ])
    }

    /**
     * One collapsible file group: header, optional warning, optional toolbar, the
     * filtered rows, and the truncation/refusal footnotes.
     *
     * Four groups in the delete dialog had grown their own near-identical copy of
     * this: produced files, referenced files, produced-outside files, and files
     * that changed during the conversation. They differed only in their copy,
     * their default selection, and whether a row may be ticked — which is exactly
     * what the props below are. Keeping one implementation is what makes the
     * section count and byte total impossible to drift apart between groups.
     *
     * @param props - section identity and copy, the rows, the selection state, the
     *   expansion state, and the search needle.
     */
    function FileSection({
      id, title, count, summary, warning, rows, readOnly, checkedOf, onToggle,
      toolbarButtons, defaultExpanded, expandedSections, onToggleSection, needle,
      emptyText, moreText, truncatedText, refused, refusedTotal, refusedText, kind, idPrefix, t,
      openDetails, setOpenDetails,
    }) {
      const visible = rows.filter(row => matches(row, needle))
      const expanded = expandedSections[id] === true
      const children = []
      if (rows.length === 0 && emptyText !== undefined) children.push(hint(`${id}-none`, emptyText))
      if (rows.length > 0 && toolbarButtons !== undefined) children.push(toolbar(`${id}-toolbar`, toolbarButtons))
      if (rows.length > 0) {
        children.push(React.createElement('div', { key: `${id}-list`, className: `${STYLE_ID}-list` },
          visible.length === 0
            ? hint('search-none', t('search.none'))
            : visible.map(row => React.createElement(FileRow, {
              key: row.id,
              idPrefix,
              row,
              kind: changedKind(kind, row),
              // A read-only row has no checkbox at all; a tickable one reads its
              // state from the caller's selection list.
              ...readOnly === true
                ? { readOnly: true }
                : { checked: checkedOf(row), onToggle: () => { onToggle(row) } },
              open: openDetails[row.id] === true,
              onToggleDetail: () => {
                setOpenDetails((current) => ({ ...current, [row.id]: current[row.id] !== true }))
              },
              t,
            }))))
      }
      if (rows.length > MAX_LISTED) children.push(hint(`${id}-more`, format(moreText, { count: rows.length - MAX_LISTED })))
      if ((refused?.length ?? 0) > 0) {
        children.push(hint(`${id}-refused`, format(refusedText ?? t('artifacts.refused'), { count: refusedTotal ?? refused.length })))
        children.push(refusedList(`${id}-refused-list`, refused, refusedTotal ?? refused.length, t))
      }
      if (truncatedText !== undefined) children.push(hint(`${id}-truncated`, truncatedText))
      return React.createElement(Section, {
        key: id,
        id,
        title,
        count,
        summary,
        warning,
        expanded,
        onToggle: () => { onToggleSection(id) },
        children: children.filter(Boolean),
      })
    }

    /** The row kind a file section reports; the changed group is its own kind. */
    function changedKind(kind, row) {
      return kind === 'changed' ? 'changed' : (kind ?? 'artifact')
    }

    /** The Session-row menu entry, placed directly after the shipped Archive row. */
    function PurgeMenuItem({ sessionId, displayTitle, useMenuOpenState, purgeStore, t }) {
      // The owner (WorkspaceBrowser) publishes this hook for every entry of the
      // menu list, exactly as it does for its own archive row. The guard is
      // static per mount, so the conditional call cannot change between renders;
      // a missing hook costs only the auto-dismiss.
      const openState = typeof useMenuOpenState === 'function' ? useMenuOpenState() : null
      const setMenuOpen = Array.isArray(openState) ? openState[1] : () => {}
      return React.createElement(MenuItemButton, {
        danger: true,
        icon: React.createElement(IconTrashOutlineRegular, { size: 14 }),
        onSelect: () => {
          if (typeof setMenuOpen === 'function') setMenuOpen(false)
          // The store stamps the nonce; passing one here would defeat the
          // monotonic counter that keeps two opens from colliding.
          purgeStore.open({ sessionId, displayTitle })
        },
      }, t('menu.purge'))
    }

    /**
     * The sidebar-foot shortcut to the recycle bin.
     *
     * The sidebar renders this beside Settings on every page, so it is the one
     * entry that does not depend on a Session row being visible. Whether it
     * shows is the user's choice, stored with the recycle-bin settings and
     * shared with the plugin page through `sidebarResource`.
     *
     * While that setting is still loading, or if reading it failed, the entry
     * shows: an unreadable preference must not hide the only always-present
     * entry point.
     */
    function TrashFooterButton({ wide, trashStore, sidebarResource, t }) {
      const snapshot = React.useSyncExternalStore(sidebarResource.subscribe, sidebarResource.getSnapshot)
      const request = React.useSyncExternalStore(trashStore.subscribe, trashStore.getSnapshot)
      const settings = snapshot?.value?.settings
      if (settings !== undefined && settings !== null && settings.showSidebarTrash === false) return null
      const active = request !== null
      const label = t('foot.trash')
      return React.createElement('button', {
        type: 'button',
        'aria-haspopup': 'dialog',
        'aria-expanded': active,
        'aria-label': label,
        title: label,
        onClick: () => { trashStore.open() },
        style: {
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          gap: 6,
          height: 28,
          padding: wide ? '0 8px' : 0,
          width: wide ? undefined : 28,
          border: 'none',
          borderRadius: 'var(--dsw-radius-sm)',
          background: active ? 'var(--dsw-alias-interactive-bg-hover)' : 'transparent',
          color: 'var(--dsw-alias-label-secondary)',
          fontSize: 13,
          cursor: 'pointer',
          whiteSpace: 'nowrap',
        },
      }, [
        React.createElement(IconTrashOutlineRegular, { key: 'icon', size: 14 }),
        wide ? React.createElement('span', { key: 'label' }, label) : null,
      ])
    }

    /** Containment for a dialog's own render and lifecycle failures. */
    class DialogBoundary extends React.Component {
      constructor(props) {
        super(props)
        this.state = { error: null }
      }

      static getDerivedStateFromError(error) {
        return { error }
      }

      componentDidCatch(error) {
        // Kept for the browser console; the panel below shows the message.
        console.error('dsh-plugin-remover: dialog failed', error)
      }

      render() {
        if (this.state.error === null) return this.props.children
        // The fallback must be dismissable. An earlier version passed an empty
        // onClose, so a render error left a modal with no way out: the X did
        // nothing, the backdrop did nothing, and the user had to reload the app.
        // A crash is exactly when the close button matters most.
        return React.createElement(Modal, {
          open: true,
          onClose: this.props.onClose ?? (() => {}),
          title: this.props.title,
          closeLabel: this.props.closeLabel,
          className: NARROW_DIALOG_CLASS,
          contentClassName: CONTENT_CLASS,
        }, React.createElement('p', {
          role: 'alert',
          style: { margin: 0, fontSize: 12, color: 'var(--dsw-alias-state-error-primary)' },
        }, String(this.state.error?.message ?? this.state.error)))
      }
    }

    /** The overlay entry for the delete dialog: one form per request. */
    function PurgeDialog({ purgeStore, t }) {
      const request = React.useSyncExternalStore(purgeStore.subscribe, purgeStore.getSnapshot)
      if (request === null) return null
      // The dialog renders into a body portal, so an uncaught render error here
      // would unmount the application root rather than just this dialog.
      return React.createElement(DialogBoundary, {
        t,
        title: t('dialog.title'),
        closeLabel: t('dialog.close'),
        // Closing goes through the store, not through PurgeForm's own state, so
        // the fallback can dismiss the dialog even though the form is what
        // failed to render.
        onClose: () => { purgeStore.close() },
      },
        React.createElement(PurgeForm, {
          key: `${request.sessionId}:${String(request.nonce)}`,
          request,
          purgeStore,
          t,
        }))
    }

    /**
     * Whether a filter matches one row.
     * @param row - one plan row.
     * @param needle - the current filter text.
     * @returns whether the row should be shown.
     */
    function matches(row, needle) {
      if (needle.trim() === '') return true
      const value = String(row.displayPath ?? row.originalPath ?? '').toLowerCase()
      return value.includes(needle.trim().toLowerCase())
    }

    /**
     * The result page: what each group took, and where it went.
     *
     * Split out of the dialog because it is a different screen with a different
     * question — "what did I just do" rather than "what should I take". Keeping it
     * here also means the delete dialog's own render is only about the decision.
     *
     * @param props - the purge result, the reload countdown, and the translator.
     */
    function PurgeDoneBody({ result, countdown, t }) {
      const removed = result.removed ?? {}
      const lines = []
      lines.push(hint('done-record', format(t('done.record'), {
        dirs: removed.directories?.length ?? 0,
        bytes: formatBytes(removed.directoryBytes ?? 0),
      })))
      if ((removed.children?.length ?? 0) > 0) {
        lines.push(hint('done-children', format(t('done.children'), { count: removed.children.length })))
      }
      if (removed.projectionCache) {
        lines.push(hint('done-cache', format(t('done.cache'), { bytes: formatBytes(removed.projectionCache.bytes ?? 0) })))
      }
      if ((removed.artifacts?.length ?? 0) > 0) {
        lines.push(hint('done-artifacts', format(t('done.artifacts'), {
          count: removed.artifacts.length,
          bytes: formatBytes(removed.artifactBytes ?? 0),
        })))
      }
      // No `done.referenced` line: a referenced file is never moved, so there is
      // nothing for the result page to report about one.
      if ((removed.changed?.length ?? 0) > 0) {
        lines.push(hint('done-changed', format(t('done.changed'), {
          count: removed.changed.length,
          bytes: formatBytes(removed.changedBytes ?? 0),
        })))
      }
      if ((removed.folders?.length ?? 0) > 0) {
        lines.push(hint('done-folders', format(t('done.folders'), {
          count: removed.folders.length,
          bytes: formatBytes(removed.folderBytes ?? 0),
        })))
      }
      if ((removed.emptyParents?.length ?? 0) > 0) {
        lines.push(hint('done-empty-parents', format(t('done.emptyParents'), { count: removed.emptyParents.length })))
      }
      if ((removed.attachments?.length ?? 0) > 0) {
        lines.push(hint('done-attachments', format(t('done.attachments'), { count: removed.attachments.length })))
      }
      // Copies taken because the file they duplicate went. Said separately so a
      // reader never wonders why the store lost something they did not tick.
      if ((removed.attachmentCopies ?? 0) > 0) {
        lines.push(hint('done-mirrors', format(t('done.mirrors'), { count: removed.attachmentCopies })))
      }
      lines.push(hint('done-where', result.toTrash === true ? t('done.trash') : t('done.direct')))
      if ((result.errors?.length ?? 0) > 0) {
        lines.push(hint('done-errors', format(t('done.errors'), { count: result.errors.length })))
        lines.push(pathList('done-errors-list', result.errors.map(row => `${row.step}: ${row.path ?? ''} — ${row.message}`)))
      }
      lines.push(hint('done-reload', format(t('done.reload'), { seconds: countdown })))
      return React.createElement(React.Fragment, null, [
        React.createElement('h3', { key: 'done', style: { margin: '0 0 6px' } }, t('done.title')),
        ...lines,
      ])
    }

    /**
     * The overflow question: the deletion cannot fit in the recycle bin.
     *
     * This is the only place the dialog can lose data without the reader having
     * aimed at a permanent delete, so it is its own screen with its own
     * acknowledgement checkbox.
     *
     * @param props - the refusal payload, the chosen answer, and its handlers.
     */
    function PurgeOverflowBody({ overflow, overflowChoice, setOverflowChoice, acknowledged, setAcknowledged, failure, t }) {
      const lines = []
      lines.push(React.createElement('h3', { key: 'overflow', style: { margin: '0 0 6px', fontSize: 13 } }, t('overflow.title')))
      lines.push(hint('overflow-body', format(t('overflow.body'), {
        incoming: formatBytes(overflow.incomingBytes ?? 0),
        cap: formatBytes(overflow.maxBytes ?? 0),
        used: formatBytes(overflow.usedBytes ?? 0),
      })))
      if (overflow.onlyPurge === true) lines.push(hint('overflow-only', t('overflow.onlyPurge')))
      const options = [checkLine({
        key: 'opt-purge',
        checked: overflowChoice === 'purge',
        onChange: () => { setOverflowChoice('purge') },
        label: t('overflow.option.purge'),
        hintText: t('overflow.option.purgeHint'),
      })]
      if (overflow.onlyPurge !== true) {
        options.push(checkLine({
          key: 'opt-empty',
          checked: overflowChoice === 'empty',
          onChange: () => { setOverflowChoice('empty') },
          label: t('overflow.option.empty'),
          hintText: t('overflow.option.emptyHint'),
        }))
      }
      lines.push(React.createElement('div', { key: 'overflow-options', style: { marginTop: 8, display: 'grid', gap: 2 } }, options))
      lines.push(React.createElement('div', { key: 'overflow-ack', style: { marginTop: 10 } },
        React.createElement(Checkbox, {
          checked: acknowledged,
          onChange: setAcknowledged,
          modalAutofocus: true,
          label: t('overflow.ack'),
        })))
      if (failure !== null) {
        lines.push(React.createElement('p', {
          key: 'overflow-failure',
          role: 'alert',
          style: { margin: '8px 0 0', fontSize: 12, color: 'var(--dsw-alias-state-error-primary)' },
        }, format(t('failed'), { reason: failure })))
      }
      return React.createElement(React.Fragment, null, lines)
    }

    /**
     * The four deletion-scope presets simple mode offers.
     *
     * Each preset is nothing but a selection: applying one sets exactly the same
     * state the detailed view's checkboxes set, so the request it produces is
     * identical in shape and the Host still re-validates every id against a fresh
     * plan. Gear 4 is the existing "keep the conversation, delete only files"
     * mode; the Host forces attachments off in that state, which is why it says so.
     *
     * Order matters: the dialog renders them 1-4 top to bottom.
     */
    const GEARS = [
      {
        id: 1,
        record: true,
        children: true,
        artifacts: false,
        folders: false,
        outside: false,
        changed: false,
        attachments: true,
      },
      {
        id: 2,
        record: true,
        children: true,
        artifacts: true,
        folders: true,
        outside: true,
        changed: false,
        attachments: true,
      },
      {
        id: 3,
        record: true,
        children: true,
        artifacts: true,
        folders: true,
        outside: true,
        changed: true,
        attachments: true,
      },
      {
        id: 4,
        record: false,
        children: false,
        artifacts: true,
        folders: false,
        outside: false,
        changed: false,
        attachments: false,
      },
    ]

    /**
     * Which preset, if any, the current detailed selection is exactly.
     *
     * "Exactly" is the point: a selection that is one file different from gear 2
     * is not gear 2, and showing it as gear 2 would tell the reader something
     * false about what the button will take.
     *
     * @param state - the current selection state.
     * @returns the matching gear id, or null for a custom selection.
     */
    function matchedGear(state) {
      const same = (left, right) => left.length === right.length && left.every(id => right.includes(id))
      for (const gear of GEARS) {
        if (state.includeRecord !== gear.record) continue
        if ((state.childIds?.length ?? 0) > 0 !== gear.children) continue
        if ((state.artifactIds?.length ?? 0) > 0 !== gear.artifacts) continue
        if ((state.folderIds?.length ?? 0) > 0 !== gear.folders) continue
        if ((state.outsideIds?.length ?? 0) > 0 !== gear.outside) continue
        if ((state.changedIds?.length ?? 0) > 0 !== gear.changed) continue
        if (state.includeAttachments !== gear.attachments) continue
        // A group that holds every row is indistinguishable from "all rows
        // ticked", which is what the preset means; `same` is then redundant but
        // kept so a partial tick cannot masquerade as the preset.
        if (gear.artifacts && !same(state.artifactIds, state.allArtifactIds)) continue
        if (gear.folders && !same(state.folderIds, state.allFolderIds)) continue
        if (gear.changed && !same(state.changedIds, state.allChangedIds)) continue
        return gear.id
      }
      return null
    }

    /**
     * The segmented control that switches between the detailed and simple views.
     *
     * @param props - the current mode and its change handler.
     */
    function ViewSwitch({ mode, onChange, t }) {
      const option = (key, label) => React.createElement('button', {
        key,
        type: 'button',
        'aria-pressed': mode === key,
        onClick: () => { if (mode !== key) onChange(key) },
        style: {
          padding: '2px 10px',
          fontSize: 12,
          borderRadius: 5,
          border: '1px solid var(--dsw-alias-border-l1)',
          background: mode === key ? 'var(--dsw-alias-interactive-bg-hover)' : 'transparent',
          color: 'inherit',
          cursor: mode === key ? 'default' : 'pointer',
          fontWeight: mode === key ? 600 : 400,
        },
      }, label)
      return React.createElement('div', {
        key: 'view-switch',
        role: 'group',
        'aria-label': t('view.label'),
        style: { display: 'flex', alignItems: 'center', gap: 6 },
      }, [
        React.createElement('span', { key: 'label', style: { fontSize: 11, color: 'var(--dsw-alias-label-secondary)' } }, t('view.label')),
        option('detailed', t('view.detailed')),
        option('simple', t('view.simple')),
      ])
    }

    /**
     * One deletion-scope card.
     *
     * @param props - the preset, its copy, its computed totals, and its handlers.
     */
    function GearCard({ gear, active, totals, onSelect, onShowDetails, t }) {
      const lines = []
      lines.push(React.createElement('div', {
        key: 'head',
        style: { display: 'flex', alignItems: 'baseline', gap: 8 },
      }, [
        React.createElement('span', { key: 'name', style: { fontSize: 12, fontWeight: active ? 600 : 400 } },
          t(`gear.${String(gear.id)}.name`)),
        React.createElement('span', {
          key: 'totals',
          style: { fontSize: 11, color: 'var(--dsw-alias-label-secondary)', fontVariantNumeric: 'tabular-nums' },
        }, totals.text),
      ]))
      lines.push(React.createElement('div', {
        key: 'hint',
        style: { fontSize: 11, color: 'var(--dsw-alias-label-secondary)', marginTop: 2 },
      }, t(`gear.${String(gear.id)}.hint`)))
      for (const [index, warning] of (totals.warnings ?? []).entries()) {
        lines.push(React.createElement('div', {
          key: `warn-${String(index)}`,
          style: { fontSize: 11, color: 'var(--dsw-alias-state-warn-primary)', marginTop: 2 },
        }, warning))
      }
      lines.push(React.createElement('div', { key: 'actions', style: { marginTop: 4 } },
        React.createElement('button', {
          type: 'button',
          onClick: onShowDetails,
          style: {
            padding: 0,
            border: 'none',
            background: 'transparent',
            color: 'var(--dsw-alias-label-secondary)',
            fontSize: 11,
            cursor: 'pointer',
            textDecoration: 'underline',
          },
          title: t('gear.showDetailsHint'),
        }, t('gear.showDetails'))))
      return React.createElement('div', {
        key: `gear-${String(gear.id)}`,
        role: 'button',
        tabIndex: 0,
        'aria-pressed': active,
        onClick: onSelect,
        onKeyDown: (event) => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault()
            onSelect()
          }
        },
        style: {
          display: 'grid',
          gap: 0,
          padding: '8px 10px',
          borderRadius: 7,
          border: active ? '1px solid var(--dsw-alias-state-accent-primary)' : '1px solid var(--dsw-alias-border-l1)',
          background: active ? 'var(--dsw-alias-bg-layer-2)' : 'transparent',
          cursor: 'pointer',
        },
      }, lines)
    }

    /**
     * The simple view: one scope preset per card, plus the live totals.
     *
     * @param props - the computed per-gear totals, the active gear, and the
     *   handlers that apply a preset or open the detailed view.
     */
    function PurgeSimpleBody({ totalsFor, activeGear, onSelectGear, onShowDetails, referencedCount, t }) {
      const cards = GEARS.map(gear => React.createElement(GearCard, {
        key: gear.id,
        gear,
        active: activeGear === gear.id,
        totals: totalsFor(gear),
        onSelect: () => { onSelectGear(gear) },
        onShowDetails: () => { onShowDetails(gear.id) },
        t,
      }))
      return React.createElement(React.Fragment, null, [
        React.createElement('p', {
          key: 'heading',
          style: { margin: '0 0 6px', fontSize: 12, fontWeight: 600 },
        }, t('gear.heading')),
        activeGear === null
          ? React.createElement('p', {
            key: 'custom',
            style: { margin: '0 0 6px', fontSize: 11, color: 'var(--dsw-alias-state-warn-primary)' },
          }, `${t('gear.custom')} — ${t('gear.customHint')}`)
          : null,
        React.createElement('div', { key: 'cards', style: { display: 'grid', gap: 6 } }, cards),
        referencedCount > 0
          ? hint('gear-referenced', format(t('gear.referenced'), { count: referencedCount }))
          : null,
      ].filter(Boolean))
    }

    /**
     * The delete dialog: scan, tick what to take, move it to the recycle bin.
     *
     * There is no acknowledgement checkbox on the normal path. Deleting here is
     * reversible — everything lands in the recycle bin — and a checkbox on a
     * reversible action only trains people to tick it. The irreversible paths
     * (the overflow question, and permanent deletion from the recycle bin) each
     * carry their own checkbox and a danger-coloured button.
     */
    function PurgeForm({ request, purgeStore, t }) {
      const [plan, setPlan] = React.useState(null)
      const [scanError, setScanError] = React.useState(null)
      const [busy, setBusy] = React.useState(false)
      const [failure, setFailure] = React.useState(null)
      const [result, setResult] = React.useState(null)
      const [countdown, setCountdown] = React.useState(0)

      // Per-section selection. `null` until the scan lands, so the defaults can
      // be applied once per request instead of fighting the user on a refresh.
      const [artifactIds, setArtifactIds] = React.useState(null)
      // Referenced files are listed, never deleted, so there is no selection
      // state for them — a state variable here would be a field the request has
      // no use for, and a checkbox that cannot act.
      //
      // Files the log named outside the working directory. Kept in their own list
      // because they were unticked by default and remain a separate decision;
      // the Host only ever sees ids, so the two lists are merged on submit.
      const [outsideIds, setOutsideIds] = React.useState([])
      // Never nullable and never defaulted to "all": these files have no
      // provenance, so an empty start is the only safe start.
      const [changedIds, setChangedIds] = React.useState([])
      // Folders ticked for whole-subtree deletion. Like the changed group, an
      // empty start is the only safe default: one tick takes everything inside.
      const [folderIds, setFolderIds] = React.useState([])
      // Removing a storage project directory that this deletion empties carries
      // no data, so it starts on; the switch is there for a reader who wants the
      // folder itself kept.
      const [emptyParents, setEmptyParents] = React.useState(true)
      const [childIds, setChildIds] = React.useState(null)
      const [includeAttachments, setIncludeAttachments] = React.useState(true)
      const [openDetails, setOpenDetails] = React.useState({})
      const [needle, setNeedle] = React.useState('')

      // Whether the conversation itself goes. Ticked by default, because that is
      // what "delete this conversation" used to mean exclusively; unticking it
      // turns the same dialog into "just take these files", which is the whole
      // reason the record group is a switch instead of a fixed heading.
      const [includeRecord, setIncludeRecord] = React.useState(true)

      // Which groups are expanded. Only the produced files start open: it is the
      // one group a reader almost always has to look at, and everything else
      // opens on demand. A group the user opens stays open across re-renders.
      const [expandedSections, setExpandedSections] = React.useState({ artifacts: true })
      const toggleSection = (key) => {
        setExpandedSections((current) => ({ ...current, [key]: current[key] !== true }))
      }
      const expandAll = (keys) => {
        setExpandedSections(Object.fromEntries(keys.map(key => [key, true])))
      }
      const collapseAll = () => { setExpandedSections({}) }

      // The overflow question, which is the only place this dialog can lose data.
      const [overflow, setOverflow] = React.useState(null)
      const [overflowChoice, setOverflowChoice] = React.useState('purge')
      const [acknowledged, setAcknowledged] = React.useState(false)

      // Which view the dialog is in. `null` means "not decided yet", so the
      // saved preference applies once the scan lands and never fights a reader
      // who switches while it is still loading.
      const [viewMode, setViewMode] = React.useState(null)
      // True once the reader switched views by hand in this dialog; after that a
      // late-arriving preference must not override their choice.
      const viewPinned = React.useRef(false)

      /**
       * Apply one deletion-scope preset to the selection state.
       *
       * A preset is only ever a selection: it sets exactly the same state the
       * detailed view's checkboxes set, so the request it produces has the same
       * shape and the Host still re-validates every id against a fresh plan. The
       * plan is passed in rather than read from state because the initial
       * preference is applied before the first render that has it.
       *
       * @param gear - one entry of `GEARS`, or null to apply nothing.
       * @param source - the plan the ids come from.
       */
      const applyGear = (gear, source) => {
        if (gear === null || source === null || source === undefined) return
        const artifacts = source.artifacts?.items ?? []
        const outside = source.artifacts?.outside ?? []
        const folders = source.folders?.items ?? []
        const changed = source.changed?.items ?? []
        const childrenList = source.children ?? []
        setIncludeRecord(gear.record)
        setChildIds(gear.children ? childrenList.map(row => row.sessionId) : [])
        setArtifactIds(gear.artifacts ? [...artifacts.map(row => row.id), ...(gear.outside ? outside.map(row => row.id) : [])] : [])
        setFolderIds(gear.folders ? folders.filter(row => row.deletable !== false).map(row => row.id) : [])
        setChangedIds(gear.changed ? changed.map(row => row.id) : [])
        // A kept conversation cannot lose its attachment objects; the Host
        // enforces that, and the preset simply states the same rule.
        setIncludeAttachments(gear.record && gear.attachments)
      }

      /** One preset by its stable id, or null when the id is not a preset. */
      const gearById = (id) => GEARS.find(gear => gear.id === id) ?? null

      React.useEffect(() => {
        let cancelled = false
        callHost('/scan', { sessionId: request.sessionId })
          .then((payload) => {
            if (cancelled) return
            // Normalise once, at the boundary. A Host half left over from an
            // earlier version omits fields this render reads, and a missing
            // field used to throw inside render — where the modal cannot recover,
            // so the dialog could not even be closed. Every group is present by
            // the time anything renders, whatever the Host sent.
            const normalized = {
              ...payload,
              store: payload?.store ?? { directories: [], bytes: 0, parents: [] },
              projectionCache: payload?.projectionCache ?? null,
              children: payload?.children ?? [],
              artifacts: payload?.artifacts ?? { items: [], outside: [], refused: [], totalBytes: 0, truncated: false },
              referenced: payload?.referenced ?? { items: [], outside: [], refused: [], totalBytes: 0, truncated: false },
              changed: payload?.changed ?? { items: [], totalBytes: 0, truncated: false, window: null },
              folders: payload?.folders ?? { items: [], truncated: false },
              attachments: payload?.attachments ?? { ids: [], items: [] },
              trash: payload?.trash ?? {},
            }
            // A Host half from 1.2.0 sends no `outside` array at all, so every
            // read of it goes through the normalised object above.
            setPlan(normalized)
            // Produced files are what "delete this conversation" means; files it
            // merely read — inside or outside — are opt-in, one by one.
            setArtifactIds((normalized.artifacts.items).map(row => row.id))
            setChildIds((normalized.children).map(row => row.sessionId))
            // Folders and the empty-project-directory cleanup start with nothing
            // ticked and the switch on, exactly as the Host would read an absent
            // field; a stale selection from a previous scan must not survive.
            setFolderIds([])
            setEmptyParents(true)
            // The dialog's saved view. An older Host half sends no preference, so
            // absence means detailed — the historical appearance.
            if (viewPinned.current !== true) {
              const savedMode = normalized.trash?.dialogMode === 'simple' ? 'simple' : 'detailed'
              setViewMode(savedMode)
              // Only seed the preset when the dialog opens straight into simple
              // mode: applying it after a reader already switched would silently
              // change a selection they had just made in the detailed view.
              if (savedMode === 'simple') applyGear(gearById(normalized.trash?.dialogGear), normalized)
            }
          })
          .catch((error) => { if (!cancelled) setScanError(error instanceof Error ? error.message : String(error)) })
        return () => { cancelled = true }
      }, [request.sessionId])

      // After a successful purge the list on screen is already stale; reloading
      // is the only honest way to show what the Host now holds.
      React.useEffect(() => {
        if (result === null || !result.ok) return undefined
        setCountdown(Math.ceil(RELOAD_DELAY_MS / 1000))
        const tick = window.setInterval(() => {
          setCountdown((value) => (value > 0 ? value - 1 : 0))
        }, 1000)
        const timer = window.setTimeout(() => { window.location.reload() }, RELOAD_DELAY_MS)
        return () => {
          window.clearInterval(tick)
          window.clearTimeout(timer)
        }
      }, [result])

      // `busy` alone cannot stop a second click in the same event batch (state
      // updates are not synchronous), so a ref gates the request itself.
      const inFlight = React.useRef(false)

      const submit = (extra) => {
        if (inFlight.current) return
        inFlight.current = true
        setBusy(true)
        setFailure(null)
        // Referenced rows have no selection state and no checkbox, so nothing
        // from that section is ever sent. The only per-file lists in the request
        // are the ones that can actually act: produced ids (inside and outside
        // share one namespace) and the uncertain changed group.
        callHost('/purge', {
          sessionId: request.sessionId,
          include: {
            // Unticking the record turns this into a files-only deletion: the
            // conversation survives, and the Host refuses to touch its
            // attachment objects in the same state.
            record: includeRecord,
            cache: includeRecord,
            children: true,
            attachments: includeRecord && includeAttachments,
            emptyParents,
          },
          artifactIds: [...(artifactIds ?? []), ...outsideIds],
          changedIds,
          folderIds,
          childIds: childIds ?? [],
          ...extra ?? {},
        })
          .then((payload) => {
            // A refusal is not a result: `nothing-matched` and `publish-failed`
            // both mean "the files are still where they were", and showing them
            // through the success page would be the same silent lie the Host used
            // to tell. A needless no-op still counts as success.
            if (payload?.ok === false && payload?.empty !== true) {
              setFailure(payload.error ?? String(payload.code ?? 'unknown'))
              return
            }
            setResult(payload)
          })
          .catch((error) => {
            if (error?.code === 'trash-overflow') {
              // Not an error: a question. Nothing was touched.
              setOverflow(error.payload)
              setOverflowChoice(error.payload?.onlyPurge === true ? 'purge' : 'empty')
              setAcknowledged(false)
            } else {
              setFailure(error instanceof Error ? error.message : String(error))
            }
          })
          .finally(() => {
            inFlight.current = false
            setBusy(false)
          })
      }

      const close = () => {
        if (busy) return
        purgeStore.close()
      }

      const toggleIn = (setter, current, id) => {
        const list = Array.isArray(current) ? current : []
        setter(list.includes(id) ? list.filter(value => value !== id) : [...list, id])
      }

      const body = []
      // Set while the compact layout renders. The footer needs it to warn that
      // the button will take files the reader never saw in a list, and the footer
      // is built outside that block.
      let unlistedFolderFiles = 0
      const title = request.displayTitle === undefined || request.displayTitle === ''
        ? request.sessionId
        : request.displayTitle

      if (result !== null && result.ok) {
        body.push(React.createElement(PurgeDoneBody, { key: 'done', result, countdown, t }))
      } else if (overflow !== null) {
        body.push(React.createElement(PurgeOverflowBody, {
          key: 'overflow',
          overflow,
          overflowChoice,
          setOverflowChoice,
          acknowledged,
          setAcknowledged,
          failure,
          t,
        }))
      } else if (scanError !== null) {
        body.push(hint('scan-failed', format(t('dialog.scanFailed'), { reason: scanError })))
      } else if (plan === null) {
        body.push(hint('scanning', t('dialog.scanning')))
      } else {
        // The compact layout starts here. Six always-open headings and six lists,
        // each with its own scrollbar, pushed the footer — and the primary button
        // — below the fold as soon as one row was expanded. What is left is one
        // sticky summary bar carrying the counts, the record switch, and the
        // filter, followed by collapsed section headers that each report their
        // own count and byte total.
        const artifacts = plan.artifacts?.items ?? []
        const artifactsOutside = plan.artifacts?.outside ?? []
        // One list: since referenced files are no longer deletable, the Host no
        // longer splits them by working directory — there is no decision left for
        // the location to inform.
        const referenced = plan.referenced?.items ?? []
        const changed = plan.changed?.items ?? []
        // Folders a whole-subtree deletion can act on. Their `fileIds` name the
        // rows already listed above, so the nested view shares one selection
        // state instead of inventing a second checkbox for the same file.
        const folders = plan.folders?.items ?? []
        const fileRowsById = new Map()
        for (const row of [...artifacts, ...changed]) {
          if (typeof row.id === 'string') fileRowsById.set(row.id, row)
        }
        const children = plan.children ?? []
        const directories = plan.store?.directories ?? []
        const attachmentIds = plan.attachments?.ids ?? []
        const attachmentItems = plan.attachments?.items ?? []
        // An attachment object holding the same bytes as a file already listed is
        // not a second thing to delete: it is the store's copy of that file. It is
        // shown inside the file's detail panel instead of as its own row, so the
        // reader is never asked to choose between two checkboxes for one picture.
        const attachmentMirrors = attachmentItems.filter(item => typeof item.mirrorOf === 'string')
        const attachmentStandalone = attachmentItems.filter(item => typeof item.mirrorOf !== 'string')
        // Produced files that sit outside the working directory. Referenced files
        // are absent by construction: they cannot be deleted, so listing one here
        // as a deletable row would be the very defect this section replaced.
        const outside = artifactsOutside

        const selectedArtifacts = (artifactIds ?? []).filter(id => artifacts.some(row => row.id === id))
        const selectedChildren = children.filter(child => (childIds ?? []).includes(child.sessionId))
        const selectedOutside = outside.filter(row => outsideIds.includes(row.id))
        // A ticked folder already takes every file inside it. Counting those
        // files again would make the summary promise more than the Host moves.
        const selectedFolders = folders.filter(row => folderIds.includes(row.id))
        const coveredByFolder = (id) => selectedFolders.some(folder => (folder.fileIds ?? []).includes(id))
        const selectedFiles = [
          ...artifacts.filter(row => selectedArtifacts.includes(row.id) && !coveredByFolder(row.id)),
          ...selectedOutside.filter(row => !coveredByFolder(row.id)),
          ...changed.filter(row => changedIds.includes(row.id) && !coveredByFolder(row.id)),
        ]
        const fileBytes = selectedFiles.reduce((sum, row) => sum + (row.bytes ?? 0), 0)
        const folderBytes = selectedFolders.reduce((sum, row) => sum + (row.bytes ?? 0), 0)
        // Files inside a ticked folder that the plan never listed: a whole-folder
        // move takes them too, so the confirmation says so before it happens.
        const unlisted = selectedFolders.reduce(
          (sum, row) => sum + Math.max(0, (Number(row.files) || 0) - (Number(row.listed) || 0)),
          0,
        )
        unlistedFolderFiles = unlisted
        // What the button is about to take. The conversation bytes count only
        // while the conversation itself is ticked, so this number is what the
        // Host will actually move rather than a rough total.
        const selectedBytes = fileBytes + folderBytes + (includeRecord
          ? (plan.store?.bytes ?? 0) + (plan.projectionCache?.exists === true ? (plan.projectionCache.bytes ?? 0) : 0)
          : 0)
        // A kept conversation keeps its attachment objects: the log stores them
        // only as digests, so removing one leaves dead images behind. The Host
        // enforces this too; the disabled checkbox is what explains it.
        const attachmentsEnabled = includeRecord

        body.push(React.createElement('div', { key: 'summary', className: SUMMARY_CLASS }, [
          React.createElement('div', {
            key: 'lines',
            style: { display: 'flex', flexWrap: 'wrap', alignItems: 'baseline', gap: '2px 12px' },
          }, [
            React.createElement('span', { key: 'counts', style: { fontSize: 12 } }, includeRecord
              ? format(t('summary.selection'), {
                dirs: directories.length,
                children: selectedChildren.length,
                files: selectedFiles.length,
                bytes: formatBytes(selectedBytes),
              })
              : format(t('summary.kept'), { files: selectedFiles.length, bytes: formatBytes(fileBytes) })),
            selectedFolders.length === 0
              ? null
              : React.createElement('span', {
                key: 'folders',
                style: { fontSize: 12, color: 'var(--dsw-alias-state-warn-primary)' },
              }, format(t('summary.folders'), { count: selectedFolders.length })),
            unlistedFolderFiles === 0
              ? null
              : React.createElement('span', {
                key: 'folders-extra',
                style: { fontSize: 12, color: 'var(--dsw-alias-state-warn-primary)' },
              }, format(t('summary.foldersExtra'), { count: unlistedFolderFiles })),
            React.createElement('span', {
              key: 'trash',
              style: { fontSize: 11, color: 'var(--dsw-alias-label-secondary)', fontVariantNumeric: 'tabular-nums' },
            }, (plan.trash?.maxBytes ?? 0) > 0
              ? format(t('trash.summary'), {
                used: formatBytes(plan.trash?.usedBytes ?? 0),
                cap: formatBytes(plan.trash.maxBytes ?? 0),
                days: plan.trash?.retentionDays ?? 0,
              })
              : format(t('trash.summaryUnlimited'), { used: formatBytes(plan.trash?.usedBytes ?? 0) })),
          ]),
          React.createElement(Checkbox, {
            key: 'record',
            checked: includeRecord,
            onChange: () => { setIncludeRecord(!includeRecord) },
            label: t('record.toggle'),
          }),
          includeRecord ? null : hint('record-toggle', t('record.toggleHint')),
          // The view switch lives in the summary bar because it is the one control
          // that changes what the rest of the dialog looks like.
          React.createElement(ViewSwitch, {
            key: 'view',
            mode: viewMode ?? 'detailed',
            onChange: (next) => {
              viewPinned.current = true
              setViewMode(next)
              // Remembering the choice is a preference, not a deletion decision:
              // a failed write must not block the dialog, so the error is ignored.
              // Switching back to simple does not re-apply a preset: that would
              // silently change a selection the reader just made by hand.
              callHost('/trash/settings', { dialogMode: next }).catch(() => {})
            },
            t,
          }),
          viewMode === 'simple'
            ? hint('view-hint', t('view.switchHint'))
            : toolbar('summary-tools', [
              tinyButton('expand', t('summary.expandAll'), () => {
                expandAll(['record', 'children', 'artifacts', 'folders', 'referenced', 'outside', 'changed', 'attachments'])
              }),
              tinyButton('collapse', t('summary.collapseAll'), collapseAll),
            ]),
          includeRecord
            ? null
            : React.createElement('span', {
              key: 'kept',
              style: { fontSize: 11, color: 'var(--dsw-alias-state-warn-primary)' },
            }, t('record.kept')),
          // The filter only applies to the detailed view's lists: the simple view
          // has no per-file rows for it to match.
          viewMode === 'simple'
            ? null
            : React.createElement('input', {
              key: 'search',
              type: 'search',
              value: needle,
              placeholder: t('search.placeholder'),
              'aria-label': t('search.placeholder'),
              onChange: (event) => { setNeedle(event.target.value) },
              style: {
                width: '100%',
                boxSizing: 'border-box',
                padding: '4px 8px',
                fontSize: 12,
                borderRadius: 6,
                border: '1px solid var(--dsw-alias-border-l1)',
                background: 'var(--dsw-alias-bg-layer-1)',
                color: 'var(--dsw-alias-label-primary)',
              },
            }),
        ]))

        if (viewMode === 'simple') {
          // One card per deletion scope. Applying a card only rewrites the same
          // selection state the detailed view edits, so the request is identical
          // in shape and the Host still re-validates every id.
          body.push(React.createElement(PurgeSimpleBody, {
            key: 'simple',
            totalsFor: (gear) => {
              const artifacts = plan.artifacts?.items ?? []
              const outside = plan.artifacts?.outside ?? []
              const folders = plan.folders?.items ?? []
              const changed = plan.changed?.items ?? []
              const deletableFolders = folders.filter(row => row.deletable !== false)
              const files = (gear.artifacts ? artifacts.length + (gear.outside ? outside.length : 0) : 0)
                + (gear.changed ? changed.length : 0)
              const folderCount = gear.folders ? deletableFolders.length : 0
              const unlistedFiles = gear.folders
                ? deletableFolders.reduce((sum, row) => sum + Math.max(0, (Number(row.files) || 0) - (Number(row.listed) || 0)), 0)
                : 0
              const childCount = gear.children ? (plan.children?.length ?? 0) : 0
              const attachmentCount = gear.record && gear.attachments ? (plan.attachments?.ids ?? []).length : 0
              const folderBytesTotal = gear.folders
                ? deletableFolders.reduce((sum, row) => sum + (Number(row.bytes) || 0), 0)
                : 0
              const fileBytesTotal = (gear.artifacts ? artifacts.reduce((sum, row) => sum + (row.bytes ?? 0), 0) : 0)
                + (gear.outside ? outside.reduce((sum, row) => sum + (row.bytes ?? 0), 0) : 0)
                + (gear.changed ? changed.reduce((sum, row) => sum + (row.bytes ?? 0), 0) : 0)
              const bytes = folderBytesTotal + fileBytesTotal
                + (gear.record
                  ? (plan.store?.bytes ?? 0) + (plan.projectionCache?.exists === true ? (plan.projectionCache.bytes ?? 0) : 0)
                  : 0)
              const warnings = []
              if (folderCount > 0 && unlistedFiles > 0) {
                warnings.push(format(t('gear.folderWarning'), { count: folderCount, unlisted: unlistedFiles }))
              }
              const totals = gear.record
                ? format(t('gear.willDelete'), {
                  dirs: (plan.store?.directories ?? []).length,
                  children: childCount,
                  files,
                  folders: folderCount,
                  unlisted: unlistedFiles,
                  attachments: attachmentCount,
                  bytes: formatBytes(bytes),
                })
                : format(t('gear.willKeep'), { files, bytes: formatBytes(fileBytesTotal) })
              const result = {
                text: totals,
                warnings,
              }
              Object.assign(result, { toString: () => totals })
              return result
            },
            activeGear: matchedGear({
              includeRecord,
              childIds,
              artifactIds: [...(artifactIds ?? []), ...outsideIds],
              folderIds,
              outsideIds,
              changedIds,
              includeAttachments,
              allArtifactIds: [...(plan.artifacts?.items ?? []), ...(plan.artifacts?.outside ?? [])].map(row => row.id),
              allFolderIds: (plan.folders?.items ?? []).filter(row => row.deletable !== false).map(row => row.id),
              allChangedIds: (plan.changed?.items ?? []).map(row => row.id),
            }),
            onSelectGear: (gear) => { applyGear(gear, plan) },
            onShowDetails: (gearId) => {
              viewPinned.current = true
              const gear = gearById(gearId)
              applyGear(gear, plan)
              setViewMode('detailed')
              // Open every group the preset touched, so "明细" lands on the rows
              // the reader just asked about rather than a wall of collapsed heads.
              const open = { record: gear.record }
              if (gear.children) open.children = true
              if (gear.artifacts) open.artifacts = true
              if (gear.folders) open.folders = true
              if (gear.outside) open.outside = true
              if (gear.changed) open.changed = true
              if (gear.attachments) open.attachments = true
              setExpandedSections(open)
            },
            referencedCount: (plan.referenced?.items ?? []).length,
            t,
          }))
        } else {

        // 1. The conversation itself. Whether it goes is decided by the switch in
        //    the summary bar; this section only describes what it is.
        body.push(React.createElement(Section, {
          key: 'record',
          id: 'record',
          title: t('section.record'),
          count: directories.length,
          summary: format(t('record.summary'), {
            dirs: directories.length,
            bytes: formatBytes(plan.store?.bytes ?? 0),
          }),
          expanded: expandedSections.record === true,
          onToggle: () => { toggleSection('record') },
          children: [
            directories.length === 0 ? hint('record-none', t('record.none')) : null,
            directories.length === 0 ? null : pathList('record-paths', directories),
            // The project directory around the Session folders is litter once its
            // last conversation leaves. It holds no data, so cleaning it starts
            // on; the switch is here because it is still a directory the reader
            // might want kept.
            (plan.store?.parents?.length ?? 0) === 0 || includeRecord !== true
              ? null
              : checkLine({
                key: 'empty-parents',
                checked: emptyParents,
                onChange: () => { setEmptyParents(!emptyParents) },
                label: format(t('record.emptyParents'), { count: plan.store.parents.length }),
                hintText: plan.store.parents.map(row => row.path).join('  ·  '),
              }),
            hint('record-cache', plan.projectionCache?.exists === true
              ? format(t('record.cache'), { bytes: formatBytes(plan.projectionCache.bytes ?? 0) })
              : t('record.cacheNone')),
            hint('record-cwd', plan.cwd === undefined || plan.cwd === null
              ? t('dialog.noCwd')
              : format(t('dialog.cwd'), { path: plan.cwd })),
            // Where a restore will put the conversation. A Host half from 1.1.0
            // does not send this, so it is optional rather than assumed.
            plan.workspace === null || plan.workspace === undefined
              ? null
              : hint('record-workspace', format(t('record.workspace'), {
                title: plan.workspace.title ?? plan.workspace.path ?? '',
              })),
          ].filter(Boolean),
        }))

        // 2. Subagent conversations, which lose their only entry point with the
        //    parent. Absent entirely when the conversation has none.
        if (children.length > 0) {
          body.push(React.createElement(Section, {
            key: 'children',
            id: 'children',
            title: t('section.children'),
            count: selectedChildren.length,
            summary: format(t('children.bytes'), {
              bytes: formatBytes(children.reduce((sum, child) => sum + (child.bytes ?? 0), 0)),
            }),
            expanded: expandedSections.children === true,
            onToggle: () => { toggleSection('children') },
            children: [
              hint('children-hint', t('children.hint')),
              React.createElement('div', { key: 'children-list', style: { display: 'grid', gap: 2 } },
                children.map(child => checkLine({
                  key: child.sessionId,
                  checked: (childIds ?? []).includes(child.sessionId),
                  onChange: () => { toggleIn(setChildIds, childIds, child.sessionId) },
                  label: `${child.title ?? child.sessionId}${child.running === true ? ` · ${t('children.running')}` : ''}`,
                  hintText: `${child.sessionId} · ${format(t('children.bytes'), { bytes: formatBytes(child.bytes) })}`,
                }))),
            ],
          }))
        }

        // 3. Produced files, each individually selectable and inspectable. This
        //    is the one group that opens by default: it is what "delete this
        //    conversation" usually has to be reviewed against.
        body.push(React.createElement(FileSection, {
          key: 'artifacts',
          id: 'artifacts',
          title: t('section.artifacts'),
          kind: 'artifact',
          idPrefix: 'a',
          count: artifacts.length,
          summary: format(t('artifacts.summary'), {
            count: selectedArtifacts.length,
            bytes: formatBytes(artifacts.filter(row => selectedArtifacts.includes(row.id)).reduce((sum, row) => sum + (row.bytes ?? 0), 0)),
          }),
          rows: artifacts,
          checkedOf: row => (artifactIds ?? []).includes(row.id),
          onToggle: row => { toggleIn(setArtifactIds, artifactIds, row.id) },
          toolbarButtons: artifacts.length === 0 ? undefined : [
            tinyButton('all', t('select.all'), () => { setArtifactIds(artifacts.map(row => row.id)) }),
            tinyButton('none', t('select.none'), () => { setArtifactIds([]) }),
          ],
          expandedSections,
          onToggleSection: toggleSection,
          needle,
          emptyText: t('artifacts.none'),
          moreText: t('artifacts.more'),
          refused: plan.artifacts?.refused ?? [],
          refusedTotal: plan.artifacts?.refusedTotal,
          openDetails,
          setOpenDetails,
          t,
        }))

        // 4. Folders the reader can remove as one unit. Ticking one moves the
        //    whole subtree, including files the plan never listed; the row says
        //    how many those are before it is ticked. Unticked (the default), the
        //    file checkboxes inside it act exactly like the flat lists above.
        if (folders.length > 0) {
          body.push(React.createElement(Section, {
            key: 'folders',
            id: 'folders',
            title: t('section.folders'),
            count: folders.length,
            summary: format(t('folders.summary'), {
              count: selectedFolders.length,
              bytes: formatBytes(folderBytes),
            }),
            warning: React.createElement('p', {
              key: 'folders-warning',
              style: {
                display: 'flex',
                gap: 6,
                alignItems: 'flex-start',
                margin: '2px 0 6px',
                fontSize: 11,
                color: 'var(--dsw-alias-state-warn-primary)',
              },
            }, [
              React.createElement(IconWarningOutlineRegular, { key: 'icon', size: 13 }),
              React.createElement('span', { key: 'text' }, t('folders.warning')),
            ]),
            expanded: expandedSections.folders === true,
            onToggle: () => { toggleSection('folders') },
            children: [
              toolbar('folders-toolbar', [
                tinyButton('none', t('select.none'), () => { setFolderIds([]) }),
              ]),
              React.createElement('div', {
                key: 'folders-list',
                className: `${STYLE_ID}-list`,
              }, folders.filter((folder) => {
                if (needle === '') return true
                if (String(folder.relative ?? folder.path).toLowerCase().includes(needle.toLowerCase())) return true
                return (folder.fileIds ?? []).some((id) => {
                  const row = fileRowsById.get(id)
                  return row !== undefined && matches(row, needle)
                })
              }).map((folder) => {
                const checked = folderIds.includes(folder.id)
                const nested = (folder.fileIds ?? [])
                  .map(id => fileRowsById.get(id))
                  .filter(row => row !== undefined)
                  .map(row => React.createElement(FileRow, {
                    key: `fold-${folder.id}-${row.id}`,
                    idPrefix: `fo-${folder.id}`,
                    row,
                    kind: changed.some(item => item.id === row.id) ? 'changed' : 'artifact',
                    // A ticked folder already takes this file, so the nested
                    // checkbox shows that fact instead of offering a control
                    // whose unticking the Host would ignore.
                    checked: checked || (artifactIds ?? []).includes(row.id) || changedIds.includes(row.id),
                    disabled: checked,
                    onToggle: () => {
                      if (changed.some(item => item.id === row.id)) toggleIn(setChangedIds, changedIds, row.id)
                      else toggleIn(setArtifactIds, artifactIds, row.id)
                    },
                    open: openDetails[row.id] === true,
                    onToggleDetail: () => {
                      setOpenDetails((current) => ({ ...current, [row.id]: current[row.id] !== true }))
                    },
                    t,
                  }))
                return React.createElement('div', { key: folder.id }, [
                  React.createElement(FolderRow, {
                    key: 'folder',
                    row: folder,
                    checked,
                    onToggle: () => { toggleIn(setFolderIds, folderIds, folder.id) },
                    open: openDetails[folder.id] === true,
                    onToggleOpen: () => {
                      setOpenDetails((current) => ({ ...current, [folder.id]: current[folder.id] !== true }))
                    },
                    t,
                    children: nested.length === 0
                      ? [hint('folder-empty-files', t('folders.noFiles'))]
                      : nested,
                  }),
                ])
              })),
              plan.folders?.truncated === true ? hint('folders-truncated', t('folders.truncated')) : null,
            ].filter(Boolean),
          }))
        }

        // 5. Files it only read. Listed, never deleted — the section has no
        //    checkboxes at all. They are shown because a reader deleting a
        //    conversation wants to know what shared the disk with it, and an
        //    image the conversation looked at is the biggest part of that answer.
        //    They are not offered for deletion because "read" cannot distinguish
        //    "I made this and read it back" from "this was already here": the log
        //    records the same `read` call either way, so deleting on it would
        //    occasionally destroy something the user never meant to give up.
        body.push(React.createElement(FileSection, {
          key: 'referenced',
          id: 'referenced',
          title: t('section.referenced'),
          kind: 'referenced',
          idPrefix: 'r',
          count: referenced.length,
          summary: format(t('referenced.summary'), {
            count: referenced.length,
            bytes: formatBytes(referenced.reduce((sum, row) => sum + (row.bytes ?? 0), 0)),
          }),
          warning: React.createElement('p', {
            key: 'referenced-warning',
            style: {
              display: 'flex',
              gap: 6,
              alignItems: 'flex-start',
              margin: '2px 0 6px',
              fontSize: 11,
              color: 'var(--dsw-alias-label-secondary)',
            },
          }, [
            React.createElement(IconChevronRightOutlineRegular, { key: 'icon', size: 13 }),
            React.createElement('span', { key: 'text' }, t('referenced.warning')),
          ]),
          rows: referenced,
          readOnly: true,
          expandedSections,
          onToggleSection: toggleSection,
          needle,
          emptyText: t('referenced.none'),
          moreText: t('referenced.more'),
          refused: plan.referenced?.refused ?? [],
          refusedTotal: plan.referenced?.refusedTotal,
          refusedText: t('referenced.refused'),
          openDetails,
          setOpenDetails,
          t,
        }))

        // 5. Files this conversation *produced* outside its working directory.
        //    1.3.0 also put the ones it merely *read* here, which meant the same
        //    section could delete a file from the project and a file from
        //    somewhere else entirely under one heading. Only the produced ones
        //    remain: those are unambiguously this conversation's output, and the
        //    only thing surprising about them is where they landed.
        if (outside.length > 0) {
          body.push(React.createElement(FileSection, {
            key: 'outside',
            id: 'outside',
            title: t('section.outside'),
            kind: 'artifact',
            idPrefix: 'x',
            count: outside.length,
            summary: format(t('outside.summary'), {
              count: selectedOutside.length,
              bytes: formatBytes(selectedOutside.reduce((sum, row) => sum + (row.bytes ?? 0), 0)),
            }),
            warning: React.createElement('p', {
              key: 'outside-warning',
              style: {
                display: 'flex',
                gap: 6,
                alignItems: 'flex-start',
                margin: '2px 0 6px',
                fontSize: 11,
                color: 'var(--dsw-alias-state-warn-primary)',
              },
            }, [
              React.createElement(IconWarningOutlineRegular, { key: 'icon', size: 13 }),
              React.createElement('span', { key: 'text' }, t('outside.warning')),
            ]),
            rows: outside,
            checkedOf: row => outsideIds.includes(row.id),
            onToggle: row => { toggleIn(setOutsideIds, outsideIds, row.id) },
            toolbarButtons: [
              tinyButton('none', t('select.none'), () => { setOutsideIds([]) }),
            ],
            expandedSections,
            onToggleSection: toggleSection,
            needle,
            openDetails,
            setOpenDetails,
            t,
          }))
        }

        // 5. Files that changed in the working directory while the conversation
        //    ran. Separate from "produced" on purpose: a conversation that runs a
        //    script never records the path the script writes, so this window is
        //    the only way to surface those products — but it equally catches
        //    anything else that touched the directory, so it must never be
        //    presented as proven, and never ticked for the user.
        {
          // `=== null` is not enough: an older Host half omits `changed`
          // entirely, so this is `undefined` and reading `.start` throws inside
          // render — where the modal's error boundary cannot recover from, so the
          // dialog becomes unclosable. Treat "no object" and "no window" alike.
          const window = plan.changed?.window
          const hasWindow = window !== null && window !== undefined
            && typeof window.start === 'number' && typeof window.end === 'number'
          const selectedChanged = changedIds.filter(id => changed.some(row => row.id === id))
          const windowWarning = React.createElement('div', { key: 'changed-warning', style: { margin: '2px 0 6px' } }, [
            hasWindow
              ? hint('changed-window', format(t('changed.window'), {
                start: new Date(window.start).toLocaleString(),
                end: new Date(window.end).toLocaleString(),
              }))
              : hint('changed-nowindow', t('changed.noWindow')),
            plan.changed?.truncated === true ? hint('changed-truncated', t('changed.truncated')) : null,
            React.createElement('p', {
              key: 'warn',
              style: {
                display: 'flex',
                gap: 6,
                alignItems: 'flex-start',
                margin: '2px 0 6px',
                fontSize: 11,
                color: 'var(--dsw-alias-state-warn-primary)',
              },
            }, [
              React.createElement(IconWarningOutlineRegular, { key: 'icon', size: 13 }),
              React.createElement('span', { key: 'text' }, t('changed.warning')),
            ]),
          ].filter(Boolean))
          body.push(React.createElement(FileSection, {
            key: 'changed',
            id: 'changed',
            title: t('section.changed'),
            kind: 'changed',
            idPrefix: 'c',
            count: changed.length,
            summary: format(t('changed.summary'), {
              count: selectedChanged.length,
              bytes: formatBytes(changed.filter(row => selectedChanged.includes(row.id)).reduce((sum, row) => sum + (row.bytes ?? 0), 0)),
            }),
            warning: windowWarning,
            rows: changed,
            checkedOf: row => changedIds.includes(row.id),
            onToggle: row => { toggleIn(setChangedIds, changedIds, row.id) },
            toolbarButtons: changed.length === 0 ? undefined : [
              tinyButton('all', t('select.all'), () => { setChangedIds(changed.map(row => row.id)) }),
              tinyButton('none', t('select.none'), () => { setChangedIds([]) }),
            ],
            expandedSections,
            onToggleSection: toggleSection,
            needle,
            emptyText: t('changed.none'),
            moreText: t('changed.more'),
            openDetails,
            setOpenDetails,
            t,
          }))
        }

        // 6. Attachment objects. The id is a sha256 digest and means nothing to a
        //    reader, so the names recorded beside it are listed underneath — this
        //    is where the images a person pasted into the conversation show up.
        //    A row whose bytes are also a listed file is not repeated here: it is
        //    the store's copy of that file, and the file row's details name it.
        {
          const named = attachmentStandalone.filter(item => typeof item.name === 'string' && item.name !== '')
          // A file attachment stored without a name still deserves a row: the
          // count is what the checkbox acts on, so silence would look like a bug.
          const unnamed = attachmentStandalone.length - named.length
          const lines = named.map((item, index) => React.createElement('div', {
            key: `${index}:${item.id}`,
          }, `${item.name}${item.bytes === null || item.bytes === undefined ? '' : ` · ${formatBytes(item.bytes)}`}`))
          if (unnamed > 0) {
            lines.push(React.createElement('div', { key: 'unnamed' }, format(t('attachments.nameless'), { count: unnamed })))
          }
          const total = attachmentIds.length
          body.push(React.createElement(Section, {
            key: 'attachments',
            id: 'attachments',
            title: t('section.attachments'),
            count: total,
            expanded: expandedSections.attachments === true,
            onToggle: () => { toggleSection('attachments') },
            children: total === 0
              ? [hint('attachments-none', t('attachments.none'))]
              : [
                checkLine({
                  key: 'attachments',
                  checked: attachmentsEnabled && includeAttachments,
                  disabled: attachmentsEnabled !== true,
                  onChange: () => { if (attachmentsEnabled) setIncludeAttachments(!includeAttachments) },
                  label: format(t('attachments.summary'), { count: total }),
                  hintText: attachmentsEnabled ? undefined : t('record.forcesAttachments'),
                }),
                attachmentMirrors.length === 0
                  ? null
                  : hint('attachments-mirrors', format(t('attachments.mirrors'), { count: attachmentMirrors.length })),
                lines.length === 0 ? null : React.createElement('div', {
                  key: 'attachments-names',
                  style: {
                    display: 'grid',
                    gap: 1,
                    margin: '2px 0 6px',
                    paddingLeft: 22,
                    fontSize: 11,
                    color: 'var(--dsw-alias-label-secondary)',
                  },
                }, lines),
                named.length > MAX_LISTED
                  ? hint('attachments-more', format(t('changed.more'), { count: named.length - MAX_LISTED }))
                  : null,
              ].filter(Boolean),
          }))
        }

        // Running state is a warning about the deletion, not a section, so it
        // stays outside the collapsible groups where it cannot be missed.
        if (plan.live === true) {
          body.push(React.createElement('p', {
            key: 'live',
            style: {
              display: 'flex',
              gap: 6,
              alignItems: 'center',
              margin: '6px 0',
              fontSize: 12,
              color: 'var(--dsw-alias-state-warn-primary)',
            },
          }, [
            React.createElement(IconWarningOutlineRegular, { key: 'icon', size: 14 }),
            React.createElement('span', { key: 'text' }, t('dialog.live')),
          ]))
        }

        if (failure !== null) {
          body.push(React.createElement('p', {
            key: 'failure',
            role: 'alert',
            style: { margin: '8px 0 0', fontSize: 12, color: 'var(--dsw-alias-state-error-primary)' },
          }, format(t('failed'), { reason: failure })))
        }
        body.push(hint('recover-hint', t('confirm.recoverHint')))
        }
      }

      const done = result !== null && result.ok
      let footer
      if (done) {
        footer = [
          React.createElement(Button, {
            key: 'reload',
            variant: 'outline',
            onClick: () => { window.location.reload() },
          }, t('done.reloadNow')),
        ]
      } else if (overflow !== null) {
        footer = [
          React.createElement(Button, {
            key: 'cancel',
            variant: 'outline',
            disabled: busy,
            onClick: () => { setOverflow(null); setAcknowledged(false); setFailure(null) },
          }, t('dialog.cancel')),
          React.createElement(Button, {
            key: 'permanent',
            variant: 'primary',
            disabled: busy || acknowledged !== true,
            style: DANGER_BUTTON_STYLE,
            onClick: () => {
              submit(overflowChoice === 'purge'
                ? { permanent: true, confirm: true, onOverflow: 'purge' }
                : { confirm: true, onOverflow: 'empty-trash' })
            },
          }, busy
            ? t('confirm.deleting')
            : overflowChoice === 'purge' ? t('overflow.confirm.purge') : t('overflow.confirm.empty')),
        ]
      } else {
        footer = [
          React.createElement(Button, {
            key: 'cancel',
            variant: 'outline',
            disabled: busy,
            onClick: close,
          }, t('dialog.cancel')),
          React.createElement(Button, {
            key: 'confirm',
            variant: 'primary',
            disabled: busy || plan === null || scanError !== null,
            onClick: () => { submit() },
          }, busy
            ? t('confirm.deleting')
            : unlistedFolderFiles > 0 ? t('confirm.trashFolders') : t('confirm.trash')),
        ]
      }

      return React.createElement(Modal, {
        open: true,
        onClose: close,
        title: t('dialog.title'),
        closeLabel: t('dialog.close'),
        description: format(t('dialog.subtitle'), { title }),
        className: DIALOG_CLASS,
        contentClassName: CONTENT_CLASS,
        footer: React.createElement(React.Fragment, null, footer),
      }, React.createElement('div', null, body))
    }

    /** The recycle-bin panel. */
    function TrashDialog({ trashStore, t }) {
      const request = React.useSyncExternalStore(trashStore.subscribe, trashStore.getSnapshot)
      if (request === null) return null
      return React.createElement(DialogBoundary, { t, title: t('trash.title'), closeLabel: t('trash.close') },
        React.createElement(TrashForm, { key: String(request.nonce), trashStore, t }))
    }

    /**
     * The recycle-bin body: groups, their files, restore, permanent delete, and
     * the two settings.
     *
     * Every irreversible action here is gated by one shared confirmation card
     * (`pending`), which carries the acknowledgement checkbox and a danger
     * button. The card is also where a failure is shown, because it is what the
     * user is looking at when the request fails.
     */
    /**
     * The recycle-bin body: groups, their files, restore, permanent delete, and
     * the two settings.
     *
     * Every irreversible action here is gated by one shared confirmation card
     * (`pending`), which carries the acknowledgement checkbox and a danger
     * button. The card is also where a failure is shown, because it is what the
     * user is looking at when the request fails.
     *
     * Selection is two maps rather than two sets: React compares state by
     * identity, and a mutated Set would leave the panel showing a selection it
     * no longer has. Whole groups and individual files can be mixed, because
     * "restore these three conversations and that one stray image" is a single
     * intention, not two.
     */
    function TrashForm({ trashStore, t }) {
      const [state, setState] = React.useState(null)
      const [error, setError] = React.useState(null)
      const [loading, setLoading] = React.useState(false)
      const [busy, setBusy] = React.useState(false)
      const [expanded, setExpanded] = React.useState({})
      const [openDetails, setOpenDetails] = React.useState({})
      const [pending, setPending] = React.useState(null)
      const [acknowledged, setAcknowledged] = React.useState(false)
      const [notice, setNotice] = React.useState(null)
      const [retention, setRetention] = React.useState('')
      const [maxMegabytes, setMaxMegabytes] = React.useState('')
      // `selectedGroups[groupKey] === true` selects a whole group;
      // `selectedItems[`${groupKey}\u0000${path}`] === true` selects one item.
      const [selectedGroups, setSelectedGroups] = React.useState({})
      const [selectedItems, setSelectedItems] = React.useState({})

      /** The composite key one item's selection is stored under. */
      const itemKey = (groupKey, path) => `${groupKey}\u0000${path}`

      const clearSelection = () => {
        setSelectedGroups({})
        setSelectedItems({})
      }

      const applyState = React.useCallback((payload) => {
        setState(payload)
        setRetention(String(payload.settings?.retentionDays ?? 0))
        const bytes = payload.settings?.maxBytes ?? 0
        setMaxMegabytes(String(Math.round(bytes / (1024 * 1024))))
      }, [])

      const load = React.useCallback(() => {
        setError(null)
        setLoading(true)
        callHost('/trash/list', {})
          .then((payload) => { applyState(payload) })
          .catch((failure) => { setError(failure instanceof Error ? failure.message : String(failure)) })
          .finally(() => { setLoading(false) })
      }, [applyState])

      React.useEffect(() => { load() }, [load])

      const inFlight = React.useRef(false)
      const run = (path, body, onDone) => {
        if (inFlight.current) return
        inFlight.current = true
        setBusy(true)
        setError(null)
        callHost(path, body)
          .then((payload) => {
            setNotice(onDone(payload))
            setPending(null)
            setAcknowledged(false)
            // A batch can change the shape of the bin completely; dropping the
            // selection with it keeps the checkboxes from pointing at rows that
            // no longer exist.
            clearSelection()
            load()
          })
          .catch((failure) => { setError(failure instanceof Error ? failure.message : String(failure)) })
          .finally(() => {
            inFlight.current = false
            setBusy(false)
          })
      }

      const closePanel = () => {
        if (busy) return
        trashStore.close()
      }

      const toggleExpanded = (key) => {
        setExpanded((current) => ({ ...current, [key]: current[key] !== true }))
        // The first expand fetches that group's files; the list route returns
        // them only for the group it was asked about.
        if (expanded[key] !== true) {
          callHost('/trash/list', { groupKey: key })
            .then((payload) => { setState(payload) })
            .catch(() => {})
        }
      }

      /** Human-readable label for one group, used by every aria-label here. */
      const titleOf = (group) => group.title ?? group.sessionId ?? group.groupKey

      /**
       * What one restore result says about the workspace the conversation went
       * back to. The Host reports three states; each gets its own sentence so a
       * conversation that could not be re-grouped is never described as if it
       * had been.
       *
       * @param session - the `sessions[]` entry of one restored group.
       * @returns the sentence, or null when the group held no conversation.
       */
      const workspaceLine = (session) => {
        const slot = session?.workspace
        if (slot === null || slot === undefined) return null
        const title = slot.path ?? ''
        const label = slot.title ?? title
        if (slot.status === 're-attached') {
          return format(t('trash.workspaceReattached'), { title: label, workspace: slot.title ?? slot.path ?? '' })
        }
        if (slot.status === 'created') {
          return format(t('trash.workspaceCreated'), { title: label, workspace: slot.title ?? slot.path ?? '' })
        }
        if (slot.status === 'subagent') {
          return format(t('trash.workspaceSubagent'), { title: label })
        }
        return format(t('trash.workspaceUngrouped'), { title: label, reason: slot.reason ?? '' })
      }

      /**
       * The sentence one restore produced: how many items, and where the
       * conversations landed.
       *
       * @param payload - the restore response.
       * @returns the notice text.
       */
      const restoreNotice = (payload) => {
        const restored = payload?.restored?.length ?? 0
        const conversations = (payload?.groups ?? []).filter(group => (group.sessions ?? []).some(row => row.conversationRestored === true))
        const lines = [conversations.length === 0
          ? format(t('trash.restoreKeptOnly'), { count: restored })
          : format(t('trash.restoreSummary'), { count: restored, sessions: conversations.length })]
        for (const group of payload?.groups ?? []) {
          for (const session of group.sessions ?? []) {
            const line = workspaceLine(session)
            if (line !== null) lines.push(line)
          }
        }
        for (const warning of payload?.warnings ?? []) lines.push(warning)
        return lines.join('\n')
      }

      const toggleGroup = (groupKey) => {
        setSelectedGroups((current) => ({ ...current, [groupKey]: current[groupKey] !== true }))
      }

      const toggleItem = (groupKey, path) => {
        setSelectedItems((current) => {
          const key = itemKey(groupKey, path)
          return { ...current, [key]: current[key] !== true }
        })
      }

      /**
       * Turn the two selection maps into the request the Host understands.
       * A group ticked as a whole is sent as a group; only the individually
       * ticked rows of other groups are sent as items.
       *
       * @returns `{groupKeys, items}`.
       */
      const selectionPayload = () => {
        const groupKeys = Object.keys(selectedGroups).filter(key => selectedGroups[key] === true)
        const items = Object.keys(selectedItems)
          .filter(key => selectedItems[key] === true)
          .map((key) => {
            const [groupKey, itemPath] = key.split('\u0000')
            return { groupKey, path: itemPath }
          })
          // A row inside a whole-selected group is already covered by it, and
          // sending both would make the Host restore the same file twice.
          .filter(row => groupKeys.includes(row.groupKey) !== true)
        return { groupKeys, items }
      }

      const body = []
      if (error !== null && pending === null) {
        body.push(hint('error', format(t('trash.failed'), { reason: error })))
      } else if (state === null) {
        body.push(hint('loading', t('trash.loading')))
      } else {
        const settings = state.settings ?? {}
        const used = state.bytes ?? 0
        const cap = state.maxBytes ?? 0
        body.push(hint('used', cap > 0
          ? format(t('trash.used'), { used: formatBytes(used), cap: formatBytes(cap) })
          : format(t('trash.usedUnlimited'), { used: formatBytes(used) })))
        if (state.overCapacity === true) {
          body.push(React.createElement('p', {
            key: 'over',
            style: { margin: '4px 0', fontSize: 12, color: 'var(--dsw-alias-state-warn-primary)' },
          }, format(t('trash.overCapacity'), { used: formatBytes(used), cap: formatBytes(cap) })))
        }
        // `trash.description` is the modal's own subtitle; repeating it in the
        // body put the same sentence on screen twice.

        if (pending !== null) {
          // The shared irreversible-action card.
          body.push(section('confirm', t('trash.confirmTitle')))
          body.push(hint('confirm-body', pending.body))
          if (error !== null) {
            body.push(React.createElement('p', {
              key: 'confirm-error',
              role: 'alert',
              style: { margin: '8px 0 0', fontSize: 12, color: 'var(--dsw-alias-state-error-primary)' },
            }, format(t('failed'), { reason: error })))
          }
          body.push(React.createElement('div', { key: 'confirm-ack', style: { marginTop: 8 } },
            React.createElement(Checkbox, {
              checked: acknowledged,
              onChange: setAcknowledged,
              modalAutofocus: true,
              label: t('trash.confirmAck'),
            })))
        } else if ((state.groups ?? []).length === 0) {
          body.push(hint('empty', t('trash.empty')))
        } else {
          const groups = state.groups ?? []
          const selection = selectionPayload()
          const selectedGroupCount = selection.groupKeys.length
          const selectedItemCount = selection.items.length
          // Bytes of what is currently ticked, so the batch buttons say how much
          // they are about to move instead of acting on an invisible amount.
          const selectedBytes = groups.reduce((sum, group) => {
            if (selection.groupKeys.includes(group.groupKey)) return sum + (group.bytes ?? 0)
            return sum + (group.items ?? [])
              .filter(item => selectedItems[itemKey(group.groupKey, item.path)] === true)
              .reduce((inner, item) => inner + (item.bytes ?? 0), 0)
          }, 0)
          const anySelected = selectedGroupCount > 0 || selectedItemCount > 0

          // The batch bar. It exists even with nothing selected, because "select
          // all" has to be reachable before a selection exists.
          body.push(toolbar('trash-selection', [
            tinyButton('all', t('trash.selectAll'), () => {
              const next = {}
              for (const group of groups) next[group.groupKey] = true
              setSelectedGroups(next)
              setSelectedItems({})
            }, { disabled: busy }),
            tinyButton('none', t('trash.selectNone'), clearSelection, { disabled: busy || anySelected !== true }),
            tinyButton('restore', t('trash.restoreSelection'), () => {
              run('/trash/restore', { groupKeys: selection.groupKeys, items: selection.items }, restoreNotice)
            }, { disabled: busy || anySelected !== true }),
            tinyButton('delete', t('trash.deleteSelection'), () => {
              setPending({
                kind: 'selection',
                groupKeys: selection.groupKeys,
                items: selection.items,
                body: format(t('trash.confirmBodySelection'), {
                  groups: selectedGroupCount,
                  items: selectedItemCount,
                  bytes: formatBytes(selectedBytes),
                }),
              })
              setAcknowledged(false)
              setError(null)
            }, {
              disabled: busy || anySelected !== true,
              style: DANGER_BUTTON_STYLE,
            }),
          ]))
          body.push(hint('selection-summary', anySelected
            ? format(t('trash.selection'), {
              groups: selectedGroupCount,
              items: selectedItemCount,
              bytes: formatBytes(selectedBytes),
            })
            : t('summary.none')))
          if (notice !== null) {
            body.push(React.createElement('p', {
              key: 'notice',
              role: 'status',
              style: { margin: '4px 0', fontSize: 12, whiteSpace: 'pre-line', color: 'var(--dsw-alias-label-secondary)' },
            }, notice))
          }

          body.push(React.createElement('div', {
            key: 'groups',
            style: { maxHeight: 320, overflowY: 'auto', display: 'grid', gap: 6, marginTop: 6, paddingRight: 4 },
          }, groups.map((group) => {
            const isOpen = expanded[group.groupKey] === true
            const title = titleOf(group)
            const groupSelected = selectedGroups[group.groupKey] === true
            const roles = group.roles ?? { record: 0, file: 0 }
            const rows = []
            // Two stacked lines rather than one grid row: with the title, the
            // item count, the deletion date, the expiry, and two buttons all
            // competing for one line, the buttons overlapped the title as soon
            // as the dialog was narrower than its content content wanted. Line
            // one is the selection box and the title (it can ellipsize), line
            // two wraps whatever else fits.
            rows.push(React.createElement('div', {
              key: 'head',
              style: { display: 'grid', gap: 4 },
            }, [
              React.createElement('div', {
                key: 'togglerow',
                style: { display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 },
              }, [
                React.createElement('input', {
                  key: 'check',
                  type: 'checkbox',
                  checked: groupSelected,
                  disabled: busy,
                  onChange: () => { toggleGroup(group.groupKey) },
                  'aria-label': `${t('trash.selectAll')} ${title}`,
                  style: { margin: 0, flex: 'none' },
                }),
                React.createElement('button', {
                  key: 'toggle',
                  type: 'button',
                  onClick: () => { toggleExpanded(group.groupKey) },
                  'aria-expanded': isOpen,
                  'aria-label': title,
                  style: {
                    display: 'flex',
                    alignItems: 'center',
                    gap: 4,
                    minWidth: 0,
                    flex: '1 1 auto',
                    padding: 0,
                    border: 'none',
                    background: 'transparent',
                    color: 'var(--dsw-alias-label-secondary)',
                    cursor: 'pointer',
                    textAlign: 'left',
                  },
                }, [
                  React.createElement(isOpen ? IconChevronDownOutlineRegular : IconChevronRightOutlineRegular, { key: 'chev', size: 14 }),
                  React.createElement('span', {
                    key: 'title',
                    style: {
                      flex: '1 1 auto',
                      minWidth: 0,
                      fontSize: 12,
                      color: 'var(--dsw-alias-label-primary)',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                    },
                  }, title),
                ]),
              ]),
              // What this group actually holds, visible without expanding it.
              // That is the difference between "deleted the conversation" and
              // "deleted only files it produced", and it decides whether a
              // restore has a conversation to hand back to a workspace.
              React.createElement('div', {
                key: 'roles',
                style: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '2px 8px', paddingLeft: 22 },
              }, [
                React.createElement('span', {
                  key: 'roles',
                  style: { fontSize: 11, color: 'var(--dsw-alias-label-secondary)' },
                }, format(t('trash.roles'), { record: roles.record ?? 0, file: roles.file ?? 0 })),
                React.createElement('span', {
                  key: 'kind',
                  style: {
                    fontSize: 11,
                    color: group.recordIncluded === true
                      ? 'var(--dsw-alias-state-warn-primary)'
                      : 'var(--dsw-alias-label-secondary)',
                  },
                }, group.recordIncluded === true ? t('trash.conversationGone') : t('trash.filesOnly')),
              ]),
              React.createElement('div', {
                key: 'bar',
                style: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '4px 8px' },
              }, [
                React.createElement('span', {
                  key: 'meta',
                  style: { fontSize: 11, color: 'var(--dsw-alias-label-secondary)' },
                }, format(t('trash.group.meta'), { count: group.itemCount ?? 0, date: formatDate(group.deletedAt) })),
                React.createElement('span', {
                  key: 'expiry',
                  style: { fontSize: 11, color: 'var(--dsw-alias-label-secondary)' },
                }, group.expiresAt === null || group.expiresAt === undefined
                  ? t('trash.group.never')
                  : format(t('trash.group.expires'), { date: formatDate(group.expiresAt) })),
                React.createElement('span', {
                  key: 'actions',
                  style: { display: 'inline-flex', flexWrap: 'wrap', gap: 4, marginLeft: 'auto' },
                }, [
                  tinyButton('restore', t('trash.restore'), () => {
                    run('/trash/restore', { groupKey: group.groupKey }, restoreNotice)
                  }, { disabled: busy, 'aria-label': `${t('trash.restore')} ${title}` }),
                  tinyButton('delete', t('trash.delete'), () => {
                    setPending({
                      kind: 'group',
                      groupKey: group.groupKey,
                      body: format(t('trash.confirmBodyGroup'), { count: group.itemCount ?? 0 }),
                    })
                    setAcknowledged(false)
                    setError(null)
                  }, {
                    disabled: busy,
                    style: DANGER_BUTTON_STYLE,
                    'aria-label': `${t('trash.delete')} ${title}`,
                  }),
                ]),
              ]),
            ]))
            if (isOpen) {
              const items = group.items ?? []
              rows.push(React.createElement('div', {
                key: 'items',
                style: { marginTop: 4, display: 'grid', gap: 4 },
              }, items.length === 0
                ? hint('items-loading', t('trash.loading'))
                : items.map(item => React.createElement(React.Fragment, { key: item.path }, [
                  React.createElement('div', {
                    key: 'row',
                    style: { display: 'grid', gap: 3, padding: '4px 6px', borderRadius: 5, background: 'var(--dsw-alias-bg-layer-1)' },
                  }, [
                    React.createElement('div', {
                      key: 'line',
                      style: { display: 'flex', alignItems: 'baseline', gap: 8, minWidth: 0 },
                    }, [
                      React.createElement('input', {
                        key: 'check',
                        type: 'checkbox',
                        checked: groupSelected || selectedItems[itemKey(group.groupKey, item.path)] === true,
                        disabled: busy || groupSelected,
                        onChange: () => { toggleItem(group.groupKey, item.path) },
                        'aria-label': item.originalPath ?? item.path,
                        style: { margin: 0, flex: 'none' },
                      }),
                      React.createElement('span', {
                        key: 'path',
                        style: { ...PATH_STYLE, flex: '1 1 auto', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
                        title: item.originalPath,
                      }, `${t(`trash.kind.${String(item.kind)}`)}: ${item.originalPath ?? item.path}`),
                      React.createElement('span', {
                        key: 'bytes',
                        style: { fontSize: 11, color: 'var(--dsw-alias-label-secondary)', whiteSpace: 'nowrap' },
                      }, formatBytes(item.bytes)),
                    ]),
                    // Which conversation this file came from. A file row is
                    // meaningless on its own: the reason it is in the bin is the
                    // conversation that produced it.
                    React.createElement('div', {
                      key: 'origin',
                      style: { fontSize: 11, color: 'var(--dsw-alias-label-secondary)', paddingLeft: 22 },
                    }, format(t('trash.producedBy'), { title })),
                    React.createElement('div', {
                      key: 'actions',
                      style: { display: 'flex', flexWrap: 'wrap', gap: 4 },
                    }, [
                      tinyButton('detail', t('detail.button'), () => {
                        setOpenDetails((current) => ({ ...current, [item.path]: current[item.path] !== true }))
                      }, { disabled: busy }),
                      tinyButton('restore', t('trash.restore'), () => {
                        run('/trash/restore', { groupKey: group.groupKey, itemPaths: [item.path] }, restoreNotice)
                      }, { disabled: busy }),
                      tinyButton('delete', t('trash.delete'), () => {
                        setPending({
                          kind: 'item',
                          groupKey: group.groupKey,
                          path: item.path,
                          body: t('trash.confirmBodyRow'),
                        })
                        setAcknowledged(false)
                        setError(null)
                      }, { disabled: busy, style: DANGER_BUTTON_STYLE }),
                    ]),
                  ]),
                  openDetails[item.path] === true
                    ? React.createElement('div', { key: 'detail' }, React.createElement(FileDetail, {
                      row: { ...item, path: item.originalPath },
                      kind: item.kind,
                      t,
                    }))
                    : null,
                ]))))
            }
            return React.createElement('div', {
              key: group.groupKey,
              style: {
                display: 'grid',
                gap: 2,
                padding: '6px 8px',
                borderRadius: 6,
                border: `1px solid ${groupSelected ? 'var(--dsw-alias-state-error-primary)' : 'var(--dsw-alias-border-l1)'}`,
                background: 'var(--dsw-alias-bg-layer-2)',
              },
            }, rows)
          })))
          if ((state.total ?? 0) > groups.length) {
            body.push(hint('truncated', format(t('trash.truncated'), { count: (state.total ?? 0) - groups.length })))
          }
        }

        // Settings, always available: the cap and retention are what decide
        // whether the next deletion asks its question.
        body.push(section('settings', t('trash.settings')))
        body.push(React.createElement('div', {
          key: 'settings-grid',
          style: { display: 'grid', gridTemplateColumns: 'auto minmax(0, 1fr)', gap: '6px 10px', alignItems: 'center' },
        }, [
          React.createElement('label', { key: 'l1', htmlFor: 'dsh-plugin-remover-retention', style: { fontSize: 12 } }, t('trash.retention')),
          React.createElement('input', {
            key: 'i1',
            id: 'dsh-plugin-remover-retention',
            type: 'number',
            min: 0,
            max: 3650,
            value: retention,
            disabled: busy,
            onChange: (event) => { setRetention(event.target.value) },
            style: { width: 120, padding: '3px 6px', fontSize: 12, borderRadius: 6, border: '1px solid var(--dsw-alias-border-l1)', background: 'var(--dsw-alias-bg-layer-1)', color: 'var(--dsw-alias-label-primary)' },
          }),
          React.createElement('span', { key: 'h1', style: { gridColumn: '2', fontSize: 11, color: 'var(--dsw-alias-label-secondary)' } }, t('trash.retentionHint')),
          React.createElement('label', { key: 'l2', htmlFor: 'dsh-plugin-remover-maxmb', style: { fontSize: 12 } }, t('trash.maxBytes')),
          React.createElement('input', {
            key: 'i2',
            id: 'dsh-plugin-remover-maxmb',
            type: 'number',
            min: 0,
            value: maxMegabytes,
            disabled: busy,
            onChange: (event) => { setMaxMegabytes(event.target.value) },
            style: { width: 120, padding: '3px 6px', fontSize: 12, borderRadius: 6, border: '1px solid var(--dsw-alias-border-l1)', background: 'var(--dsw-alias-bg-layer-1)', color: 'var(--dsw-alias-label-primary)' },
          }),
          React.createElement('span', { key: 'h2', style: { gridColumn: '2', fontSize: 11, color: 'var(--dsw-alias-label-secondary)' } }, t('trash.maxBytesHint')),
        ]))
        body.push(toolbar('settings-actions', [
          tinyButton('save', t('trash.save'), () => {
            const days = Number(retention)
            const megabytes = Number(maxMegabytes)
            run('/trash/settings', {
              retentionDays: Number.isFinite(days) ? days : 0,
              maxBytes: Number.isFinite(megabytes) ? megabytes * 1024 * 1024 : 0,
            }, () => t('trash.saved'))
          }, { disabled: busy }),
        ]))
      }

      let footer
      if (pending !== null) {
        footer = [
          React.createElement(Button, {
            key: 'cancel',
            variant: 'outline',
            disabled: busy,
            onClick: () => { setPending(null); setAcknowledged(false); setError(null) },
          }, t('dialog.cancel')),
          React.createElement(Button, {
            key: 'confirm',
            variant: 'primary',
            disabled: busy || acknowledged !== true,
            style: DANGER_BUTTON_STYLE,
            onClick: () => {
              if (pending.kind === 'all') {
                run('/trash/delete', { all: true, confirm: true }, () => t('trash.confirmed'))
              } else if (pending.kind === 'group') {
                run('/trash/delete', { groupKeys: [pending.groupKey], confirm: true }, () => t('trash.confirmed'))
              } else if (pending.kind === 'selection') {
                run('/trash/delete', {
                  groupKeys: pending.groupKeys,
                  items: pending.items,
                  confirm: true,
                }, () => t('trash.confirmed'))
              } else {
                run('/trash/delete', { items: [{ groupKey: pending.groupKey, path: pending.path }], confirm: true }, () => t('trash.confirmed'))
              }
            },
          }, busy ? t('confirm.deleting') : t('trash.delete')),
        ]
      } else {
        footer = [
          React.createElement(Button, {
            key: 'empty',
            variant: 'primary',
            style: DANGER_BUTTON_STYLE,
            disabled: busy || state === null || (state.groups ?? []).length === 0,
            onClick: () => {
              setPending({ kind: 'all', body: t('trash.confirmBodyAll') })
              setAcknowledged(false)
              setError(null)
            },
          }, t('trash.emptyAll')),
          React.createElement(Button, {
            key: 'refresh',
            variant: 'outline',
            disabled: busy || loading,
            onClick: load,
          }, t('trash.refresh')),
          React.createElement(Button, {
            key: 'close',
            variant: 'outline',
            onClick: closePanel,
          }, t('trash.close')),
        ]
      }

      return React.createElement(Modal, {
        open: true,
        onClose: closePanel,
        title: t('trash.title'),
        closeLabel: t('trash.close'),
        description: t('trash.description'),
        className: NARROW_DIALOG_CLASS,
        contentClassName: CONTENT_CLASS,
        footer: React.createElement(React.Fragment, null, footer),
      }, React.createElement('div', null, body))
    }

    /** The hidden subagent-conversation panel. */
    function HiddenDialog({ hiddenStore, purgeStore, t }) {
      const request = React.useSyncExternalStore(hiddenStore.subscribe, hiddenStore.getSnapshot)
      if (request === null) return null
      return React.createElement(DialogBoundary, { t, title: t('hidden.title'), closeLabel: t('hidden.close') },
        React.createElement(HiddenForm, {
          key: String(request.nonce),
          hiddenStore,
          purgeStore,
          t,
        }))
    }

    /**
     * The hidden-conversation list.
     *
     * Deleting a row here opens the same delete dialog every other entry uses,
     * so the subagent path is not a second, less careful implementation: it gets
     * the same plan, the same per-file selection, and the same recycle bin.
     */
    function HiddenForm({ hiddenStore, purgeStore, t }) {
      const [rows, setRows] = React.useState(null)
      const [total, setTotal] = React.useState(0)
      const [error, setError] = React.useState(null)
      const [loading, setLoading] = React.useState(false)

      const load = React.useCallback(() => {
        setError(null)
        setLoading(true)
        callHost('/hidden', {})
          .then((payload) => {
            setRows(payload.rows ?? [])
            setTotal(payload.total ?? 0)
          })
          .catch((failure) => { setError(failure instanceof Error ? failure.message : String(failure)) })
          .finally(() => { setLoading(false) })
      }, [])

      React.useEffect(() => { load() }, [load])

      const body = []
      if (error !== null) body.push(hint('error', format(t('hidden.failed'), { reason: error })))
      else if (loading || rows === null) body.push(hint('loading', t('hidden.loading')))
      else if (rows.length === 0) body.push(hint('none', t('hidden.none')))
      else {
        body.push(hint('count', format(t('hidden.count'), { count: total })))
        body.push(React.createElement('div', {
          key: 'rows',
          style: { display: 'grid', gap: 6, maxHeight: 320, overflowY: 'auto', marginTop: 6, paddingRight: 4 },
        }, rows.map(row => React.createElement('div', {
          key: row.sessionId,
          style: {
            display: 'grid',
            gridTemplateColumns: 'minmax(0, 1fr) auto',
            gap: 8,
            alignItems: 'center',
            padding: '6px 8px',
            borderRadius: 6,
            border: '1px solid var(--dsw-alias-border-l1)',
            background: 'var(--dsw-alias-bg-layer-2)',
          },
        }, [
          React.createElement('div', { key: 'text', style: { minWidth: 0 } }, [
            React.createElement('div', {
              key: 'title',
              style: { fontSize: 12, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
            }, row.title ?? row.sessionId),
            React.createElement('div', {
              key: 'meta',
              style: { fontSize: 11, color: 'var(--dsw-alias-label-secondary)', marginTop: 2 },
            }, [
              row.parentPresent === true
                ? format(t('hidden.parent'), { title: row.parentTitle ?? row.parentSession ?? '?' })
                : t('hidden.orphan'),
              ` · ${format(t('hidden.bytes'), { bytes: formatBytes(row.bytes ?? 0) })}`,
              row.running === true ? ` · ${t('hidden.running')}` : '',
            ].join('')),
          ]),
          React.createElement(Button, {
            key: 'delete',
            variant: 'outline',
            // Without this every row button reads just "Delete", leaving a
            // screen-reader user no way to tell one row from another.
            'aria-label': format(t('hidden.deleteRow'), { title: row.title ?? row.sessionId }),
            onClick: () => {
              hiddenStore.close()
              purgeStore.open({ sessionId: row.sessionId, displayTitle: row.title ?? row.sessionId })
            },
          }, t('hidden.delete')),
        ]))))
        if (total > rows.length) {
          body.push(hint('truncated', format(t('hidden.truncated'), { count: total - rows.length })))
        }
      }

      const footer = [
        React.createElement(Button, {
          key: 'refresh',
          variant: 'outline',
          disabled: loading,
          onClick: load,
        }, t('hidden.refresh')),
        React.createElement(Button, {
          key: 'close',
          variant: 'outline',
          onClick: () => { hiddenStore.close() },
        }, t('hidden.close')),
      ]

      return React.createElement(Modal, {
        open: true,
        onClose: () => { hiddenStore.close() },
        title: t('hidden.title'),
        closeLabel: t('hidden.close'),
        description: t('hidden.description'),
        className: NARROW_DIALOG_CLASS,
        contentClassName: CONTENT_CLASS,
        footer: React.createElement(React.Fragment, null, footer),
      }, React.createElement('div', null, body))
    }

    /**
     * The plugin's own section on its page in Plugins.
     *
     * This is the surface that makes every deletable conversation reachable:
     * the row menu needs a Session row, and the sidebar never renders one for a
     * subagent conversation. A section on the plugin's page needs no Session at
     * all, so it is where the recycle bin, the hidden-conversation list, the
     * retention settings, and the sidebar-entry switch live.
     *
     * It renders nothing for any other bundle's page.
     *
     * @param props - the page subject, and this plugin's stores.
     */
    function PluginsSection({ subject, trashStore, hiddenStore, sidebarResource, t }) {
      const [state, setState] = React.useState(null)
      const [error, setError] = React.useState(null)
      const [saving, setSaving] = React.useState(false)

      const load = React.useCallback(() => {
        setError(null)
        Promise.all([callHost('/trash/list', {}), callHost('/hidden', {})])
          .then(([trash, hidden]) => {
            setState({ trash, hidden })
            // The sidebar entry reads the same settings; publishing them here
            // saves it a request and keeps the two surfaces from disagreeing.
            sidebarResource.set(trash)
          })
          .catch((failure) => { setError(failure instanceof Error ? failure.message : String(failure)) })
      }, [sidebarResource])

      React.useEffect(() => {
        // Only this bundle's page carries the section; another bundle's page
        // must not fire this plugin's requests.
        if (subject?.kind !== 'bundle' || subject?.pkg?.name !== NS) return
        load()
      }, [subject?.kind, subject?.pkg?.name, load])

      if (subject?.kind !== 'bundle' || subject?.pkg?.name !== NS) return null

      /** Flip the sidebar entry; the sidebar re-renders from the same store. */
      const toggleSidebarEntry = (next) => {
        if (saving) return
        setSaving(true)
        // The checkbox and the sidebar both read this setting, so they are the
        // feedback: a success needs no toast, and a failure is reported below.
        callHost('/trash/settings', { showSidebarTrash: next })
          .then((payload) => {
            setState((current) => (current === null ? current : { ...current, trash: { ...current.trash, settings: payload.settings } }))
            sidebarResource.set({ ...(sidebarResource.getSnapshot().value ?? {}), settings: payload.settings })
          })
          .catch((failure) => { setError(failure instanceof Error ? failure.message : String(failure)) })
          .finally(() => { setSaving(false) })
      }

      /** Write one dialog preference; a failure is reported, never swallowed. */
      const saveDialogPreference = (patch) => {
        if (saving) return
        setSaving(true)
        callHost('/trash/settings', patch)
          .then((payload) => {
            setState((current) => (current === null ? current : { ...current, trash: { ...current.trash, settings: payload.settings } }))
            sidebarResource.set({ ...(sidebarResource.getSnapshot().value ?? {}), settings: payload.settings })
          })
          .catch((failure) => { setError(failure instanceof Error ? failure.message : String(failure)) })
          .finally(() => { setSaving(false) })
      }

      const body = []
      body.push(React.createElement('h3', { key: 'title', style: { margin: '0 0 4px', fontSize: 13 } }, t('panel.title')))
      body.push(hint('hint', t('panel.hint')))

      if (error !== null) body.push(hint('error', format(t('panel.failed'), { reason: error })))
      else if (state === null) body.push(hint('loading', t('panel.loading')))
      else {
        const trash = state.trash ?? {}
        const hidden = state.hidden ?? {}
        const groups = trash.groups ?? []
        const bytes = trash.bytes ?? 0
        const cap = trash.settings?.maxBytes ?? 0
        const days = trash.settings?.retentionDays ?? 0
        const rows = hidden.total ?? (hidden.rows ?? []).length
        const lines = [
          {
            key: 'trash',
            label: t('panel.trash'),
            value: groups.length === 0 ? t('panel.trashEmpty') : format(t('panel.trashValue'), { count: groups.length, bytes: formatBytes(bytes) }),
            onOpen: () => { trashStore.open() },
          },
          {
            key: 'hidden',
            label: t('panel.hidden'),
            value: format(t('panel.hiddenValue'), { count: rows }),
            onOpen: () => { hiddenStore.open() },
          },
          {
            key: 'settings',
            label: t('panel.settings'),
            value: cap > 0
              ? format(t('panel.settingsValue'), { days, cap: formatBytes(cap) })
              : t('panel.settingsValueUnlimited'),
            onOpen: () => { trashStore.open() },
          },
        ]
        body.push(React.createElement('div', {
          key: 'lines',
          style: { display: 'grid', gap: 4, marginTop: 8 },
        }, lines.map(line => React.createElement('div', {
          key: line.key,
          style: {
            display: 'grid',
            gridTemplateColumns: 'auto minmax(0, 1fr) auto',
            gap: 10,
            alignItems: 'center',
            padding: '6px 8px',
            borderRadius: 6,
            border: '1px solid var(--dsw-alias-border-l1)',
            background: 'var(--dsw-alias-bg-layer-2)',
          },
        }, [
          React.createElement('span', { key: 'label', style: { fontSize: 12 } }, line.label),
          React.createElement('span', {
            key: 'value',
            style: { fontSize: 12, color: 'var(--dsw-alias-label-secondary)', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
          }, line.value),
          React.createElement(Button, {
            key: 'open',
            variant: 'outline',
            size: 'sm',
            onClick: line.onOpen,
          }, t('panel.open')),
        ]))))
        if (trash.overCapacity === true) {
          body.push(hint('over', t('panel.overflow')))
        }
        // The sidebar entry is the only surface that exists on every page, so
        // whether it shows is a setting rather than a hard-coded choice.
        body.push(React.createElement('div', {
          key: 'sidebar-toggle',
          style: { marginTop: 10, paddingTop: 8, borderTop: '1px solid var(--dsw-alias-border-l1)' },
        }, [
          React.createElement(Checkbox, {
            key: 'check',
            checked: trash.settings?.showSidebarTrash !== false,
            disabled: saving,
            onChange: (checked) => { toggleSidebarEntry(checked === true) },
            label: t('panel.showInSidebar'),
          }),
          hint('sidebar-toggle-hint', t('panel.showInSidebarHint')),
        ]))
        body.push(React.createElement(DialogPreferences, {
          key: 'dialog-preferences',
          settings: trash.settings ?? {},
          saving,
          onChange: saveDialogPreference,
          t,
        }))
        body.push(toolbar('actions', [
          tinyButton('refresh', t('panel.refresh'), load),
        ]))
      }

      return React.createElement('div', {
        style: { padding: '2px 0 8px' },
      }, body)
    }

    /**
     * The dialog-view preferences on the plugin page.
     *
     * Two settings: which view the delete dialog opens in, and which deletion
     * scope simple mode starts on. Both are presentation only — neither can
     * change what a deletion takes, because the dialog always re-reads the plan
     * and the Host always re-validates the ids.
     *
     * @param props - the stored settings, the saving flag, and the writer.
     */
    function DialogPreferences({ settings, saving, onChange, t }) {
      const mode = settings.dialogMode === 'simple' ? 'simple' : 'detailed'
      const gear = GEARS.find(row => row.id === settings.dialogGear) ?? GEARS[0]
      const options = GEARS.map(row => React.createElement('option', {
        key: String(row.id),
        value: String(row.id),
      }, t(`gear.${String(row.id)}.name`)))
      // The counts in the option labels would need a scan, and the plugin page has
      // no conversation to scan; the preset's name is the useful part here.
      return React.createElement('div', {
        key: 'dialog-preferences',
        style: { marginTop: 10, paddingTop: 8, borderTop: '1px solid var(--dsw-alias-border-l1)' },
      }, [
        React.createElement('div', { key: 'title', style: { fontSize: 12, fontWeight: 600, marginBottom: 4 } },
          t('panel.dialogView')),
        hint('dialog-view-hint', t('panel.dialogViewHint')),
        React.createElement(ViewSwitch, {
          key: 'mode',
          mode,
          onChange: (next) => { onChange({ dialogMode: next }) },
          t,
        }),
        React.createElement('div', { key: 'gear-line', style: { marginTop: 8, display: 'grid', gap: 4 } }, [
          React.createElement('span', { key: 'label', style: { fontSize: 12 } }, t('panel.dialogGear')),
          React.createElement('select', {
            key: 'gear',
            value: String(gear.id),
            disabled: saving,
            'aria-label': t('panel.dialogGear'),
            onChange: (event) => { onChange({ dialogGear: Number(event.target.value) }) },
            style: {
              padding: '3px 6px',
              fontSize: 12,
              borderRadius: 6,
              border: '1px solid var(--dsw-alias-border-l1)',
              background: 'var(--dsw-alias-bg-layer-1)',
              color: 'var(--dsw-alias-label-primary)',
            },
          }, options),
          hint('dialog-gear-hint', t('panel.dialogGearHint')),
        ]),
      ])
    }

    /**
     * Put this plugin's one stylesheet in the document head.
     *
     * The dialogs need geometry the shipped `Modal` cannot be given through its
     * props (it takes class names, not styles), so the rules go in a `<style>`
     * element instead of inline. Registering it inside an effect means disposal
     * removes it, and the `document` guard keeps the module loadable where there
     * is no DOM at all (the offline suite).
     *
     * @returns the cleanup function.
     */
    function mountStyles() {
      if (typeof document === 'undefined' || document === null) return () => {}
      const existing = document.getElementById(STYLE_ID)
      if (existing !== null) existing.remove()
      const element = document.createElement('style')
      element.id = STYLE_ID
      element.textContent = STYLE_TEXT
      document.head.appendChild(element)
      return () => { element.remove() }
    }

    /**
     * @param ctx - client plugin context.
     */
    function apply(ctx) {
      ctx.effect(() => ctx.locale.register(NS, { zh: ZH, en: EN }), `${NS}: dictionaries`)
      ctx.effect(() => mountStyles(), `${NS}: stylesheet`)
      const purgeStore = createStore()
      const trashStore = createStore()
      const hiddenStore = createStore()
      const sidebarResource = createResource(() => callHost('/trash/settings', {}))

      ctx.effect(() => ctx.slots.inject('sidebar.workspaces.session.menu.item', () => ctx.slots.register({
        name: 'sidebar.workspaces.session.menu.item',
        id: 'remover-session',
        // The shipped Archive row is order 400; 410 puts this row right after
        // it, before any plugin that appends at 500+.
        order: 410,
        locale: NS,
        inject: () => ({ purgeStore }),
      }, PurgeMenuItem)), `${NS}: session row menu`)

      // The recycle-bin shortcut at the foot of the sidebar, above the shipped
      // Settings row. It is the only entry point that needs neither a Session
      // row nor the plugin's page to be open; the user can switch it off from
      // the plugin page, and it stays on while that setting is unreadable.
      ctx.effect(() => ctx.slots.inject('sidebar.footer.action', () => ctx.slots.register({
        name: 'sidebar.footer.action',
        id: 'remover-trash-foot',
        // The shipped footer occupants start at 100; 150 keeps this beside them
        // and before anything a later plugin appends.
        order: 150,
        locale: NS,
        inject: () => ({ trashStore, sidebarResource }),
      }, TrashFooterButton)), `${NS}: sidebar recycle-bin entry`)

      // The reachable surface for hidden conversations. A row menu needs a
      // Session row, and the harness never renders one for a subagent Session;
      // a section on this plugin's own page needs no Session at all.
      ctx.effect(() => ctx.slots.inject('plugins.detail.section', () => ctx.slots.register({
        name: 'plugins.detail.section',
        id: 'remover-trash',
        locale: NS,
        inject: () => ({ trashStore, hiddenStore, sidebarResource }),
      }, PluginsSection)), `${NS}: plugins page section`)

      // All three dialogs render from the overlay so the page's own layout and
      // stacking context cannot cut them off.
      ctx.effect(() => ctx.slots.inject('shell.overlay', () => ctx.slots.register({
        name: 'shell.overlay',
        id: 'remover-dialog',
        locale: NS,
        inject: () => ({ purgeStore }),
      }, PurgeDialog)), `${NS}: delete dialog`)

      ctx.effect(() => ctx.slots.inject('shell.overlay', () => ctx.slots.register({
        name: 'shell.overlay',
        id: 'remover-trash-dialog',
        locale: NS,
        inject: () => ({ trashStore }),
      }, TrashDialog)), `${NS}: trash dialog`)

      ctx.effect(() => ctx.slots.inject('shell.overlay', () => ctx.slots.register({
        name: 'shell.overlay',
        id: 'remover-hidden-dialog',
        locale: NS,
        inject: () => ({ hiddenStore, purgeStore }),
      }, HiddenDialog)), `${NS}: hidden dialog`)
    }

    return { name: NS, inject: ['slots', 'locale'], apply }
  },
})
