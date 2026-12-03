import * as React from "react";
import { GitPullRequestCommentThread, GitPullRequestIteration } from "azure-devops-extension-api/Git";
import { LayerFile } from "../../core/api/services";
import { anchorForRow } from "../../core/diff/anchors";
import { highlightLines, languageForPath } from "../../core/diff/highlight";
import { buildDiffRows, DiffRow, expandGap } from "../../core/diff/lineDiff";
import { bucketThreads, placeThreads } from "../../core/diff/threads";
import { buildThreadPayload, fallbackComment } from "../../core/diff/threadPayload";
import { PrInfo } from "../../core/stack/types";
import { ErrorBanner, MoreSentinel, Spinner, useAsync, useIncremental } from "../common/components";
import { dirName, fileName } from "../common/format";
import { useService } from "../context";
import { buildTree, changeLetter, flattenTree, matchesFileFilter, treeOrder } from "./tree";
import { Composer, ThreadView } from "./Threads";

export type DiffMode = "layer" | "all";

interface Props {
  pr: PrInfo;
  /** Parent PR in the stack, if any; enables the stack-layer mode. */
  parent?: PrInfo;
  iterations: GitPullRequestIteration[];
  threads: GitPullRequestCommentThread[];
  mode: DiffMode;
  onModeChange: (m: DiffMode) => void;
  onChanged: () => void;
  nativeFilesUrl: string;
  /**
   * The page does not scroll our document (the PR tab iframe grows to fit its content), so a sticky tree cannot follow:
   * tree and diffs get a fixed height and scroll on their own instead.
   */
  contained?: boolean;
}

type FileEntry = LayerFile & { changeTrackingId?: number };

interface FileSet {
  files: FileEntry[];
  baseSha: string;
  headSha: string;
  /** Commit the native view uses as its left side; used to anchor comments on deleted lines. */
  nativeBaseSha: string;
}

const MAX_ROWS = 4000;
const ROW_STEP = 400;

/** Height of the contained layout; the host viewport is not visible from the iframe, so the screen is the best estimate. */
function containedHeight(): number {
  return Math.max(480, (window.screen?.availHeight || 900) - 320);
}

/**
 * Path of the diff that crosses the middle of the visible area of `viewer`, updated on any scroll.
 * The middle (not the top) lets short files between two long ones get their turn.
 * Works for both layouts: the viewer scrolling itself, or the whole document scrolling past it.
 */
function useFileInView(viewer: React.RefObject<HTMLElement>, version: unknown): string | undefined {
  const [path, setPath] = React.useState<string>();
  React.useEffect(() => {
    let frame = 0;
    const update = () => {
      frame = 0;
      const el = viewer.current;
      if (!el) return;
      const files = Array.from(el.querySelectorAll<HTMLElement>(".sp-diff-file[data-path]"));
      if (!files.length) return setPath(undefined);
      const box = el.getBoundingClientRect();
      const top = Math.max(box.top, 0);
      const bottom = Math.min(box.bottom, window.innerHeight);
      const half = Math.max(0, bottom - top) / 2;
      const scroller = el.scrollHeight > el.clientHeight + 1 ? el : document.scrollingElement;
      // Diffs near the end can never scroll up to the middle, so over the last half screen of scrolling
      // the line slides down to the bottom edge and each of them still gets its turn.
      const remaining = scroller ? scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight : half;
      const line = top + half + Math.max(0, half - remaining);
      let current = files[0];
      for (const f of files) {
        if (f.getBoundingClientRect().top > line) break;
        current = f;
      }
      setPath(current.dataset.path);
    };
    const onScroll = () => {
      if (!frame) frame = requestAnimationFrame(update);
    };
    update();
    document.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", onScroll);
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", onScroll);
    };
  }, [viewer, version]);
  return path;
}

export function FilesView({ pr, parent, iterations, threads, mode, onModeChange, onChanged, nativeFilesUrl, contained }: Props) {
  const service = useService();
  const latest = iterations[iterations.length - 1];
  const headSha = latest?.sourceRefCommit?.commitId ?? pr.headSha;

  // The file list streams in page by page: the tree and the first diffs render while later pages are still loading.
  const [fileSet, setFileSet] = React.useState<{ data?: FileSet; loading: boolean; error?: unknown }>({ loading: true });
  React.useEffect(() => {
    let alive = true;
    setFileSet({ loading: true });
    if (!latest) {
      setFileSet({ data: { files: [], baseSha: "", headSha, nativeBaseSha: "" }, loading: false });
      return;
    }
    const nativeBase = latest.commonRefCommit?.commitId ?? "";
    const show = (files: FileEntry[], baseSha: string, loading: boolean) =>
      alive && setFileSet({ data: { files: [...files].sort((a, b) => a.path.localeCompare(b.path)), baseSha, headSha, nativeBaseSha: nativeBase }, loading });
    (async () => {
      try {
        if (mode === "layer" && parent) {
          // Tracking ids are only needed when commenting, so the native listing runs alongside the layer diff.
          const nativeAll = service.getNativeChanges(pr, latest.id);
          nativeAll.catch(() => undefined);
          const soFar: FileEntry[] = [];
          const range = await service.getLayerRange({ ...pr, headSha }, parent, (base, page) => {
            soFar.push(...page);
            show(soFar, base, true);
          });
          show(range.files, range.baseSha, true);
          const tracking = new Map((await nativeAll).map((f) => [f.path, f.changeTrackingId]));
          show(range.files.map((f) => ({ ...f, changeTrackingId: tracking.get(f.path) })), range.baseSha, false);
        } else {
          const soFar: FileEntry[] = [];
          const all = await service.getNativeChanges(pr, latest.id, 0, (page) => {
            soFar.push(...page);
            show(soFar, nativeBase, true);
          });
          show(all, nativeBase, false);
        }
      } catch (error) {
        if (alive) setFileSet((s) => ({ ...s, error, loading: false }));
      }
    })();
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pr.id, headSha, mode, parent?.id]);

  return (
    <FileBrowser
      pr={pr}
      fileSet={fileSet}
      threads={threads}
      iterationId={latest?.id}
      onChanged={onChanged}
      contained={contained}
      resetKey={`${mode}|${parent?.id}|${pr.id}`}
      toolbar={
        <>
          {parent ? (
            <span className="sp-segment" role="group" aria-label="Diff mode">
              <button className={mode === "layer" ? "active" : ""} onClick={() => onModeChange("layer")} title={`Only the changes introduced on top of !${parent.id}`}>
                This PR only
              </button>
              <button className={mode === "all" ? "active" : ""} onClick={() => onModeChange("all")} title="Everything against the target branch, like the native view">
                All changes
              </button>
            </span>
          ) : (
            <span className="sp-segment">
              <button className="active">All changes</button>
            </span>
          )}
        </>
      }
      info={
        mode === "layer" && parent ? (
          <span className="sp-muted" style={{ fontSize: 12 }}>
            Showing changes since !{parent.id} ({fileSet.data?.baseSha.slice(0, 8)}..{headSha.slice(0, 8)})
          </span>
        ) : undefined
      }
      nativeFilesUrl={nativeFilesUrl}
      showInheritedComments={mode === "layer"}
    />
  );
}

/** Read-only diff of a single commit against its first parent. */
export function CommitView({ pr, commitId, contained }: { pr: PrInfo; commitId: string; contained?: boolean }) {
  const service = useService();
  const [state, setState] = React.useState<{ data?: FileSet; loading: boolean; error?: unknown }>({ loading: true });
  React.useEffect(() => {
    let alive = true;
    setState({ loading: true });
    const show = (files: FileEntry[], baseSha: string, loading: boolean) =>
      alive && setState({ data: { files: [...files].sort((a, b) => a.path.localeCompare(b.path)), baseSha, headSha: commitId, nativeBaseSha: baseSha }, loading });
    service
      .getCommitChanges(pr.repositoryId, commitId, undefined)
      .then(
        (r) => show(r.files, r.baseSha, false),
        (error) => alive && setState({ loading: false, error })
      );
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pr.repositoryId, commitId]);
  return <FileBrowser pr={pr} fileSet={state} threads={[]} onChanged={() => undefined} contained={contained} resetKey={commitId} />;
}

const TREE_WIDTH_KEY = "sp.treeWidth";
const TREE_MIN = 160;
const TREE_DEFAULT = 300;

function loadTreeWidth(): number {
  try {
    const v = Number(localStorage.getItem(TREE_WIDTH_KEY));
    return v >= TREE_MIN ? v : TREE_DEFAULT;
  } catch {
    return TREE_DEFAULT;
  }
}

/** Tree + diffs for a set of changed files. Read-only (no commenting) when `iterationId` is undefined. */
function FileBrowser({ pr, fileSet, threads, iterationId, onChanged, contained, resetKey, toolbar, info, nativeFilesUrl, showInheritedComments }: {
  pr: PrInfo;
  fileSet: { data?: FileSet; loading: boolean; error?: unknown };
  threads: GitPullRequestCommentThread[];
  iterationId?: number;
  onChanged: () => void;
  contained?: boolean;
  resetKey: string;
  toolbar?: React.ReactNode;
  info?: React.ReactNode;
  nativeFilesUrl?: string;
  showInheritedComments?: boolean;
}) {
  const [selected, setSelected] = React.useState<string>();
  const [collapsed, setCollapsed] = React.useState(new Set<string>());
  const [filter, setFilter] = React.useState("");
  const [showInherited, setShowInherited] = React.useState(false);
  const [treeWidth, setTreeWidth] = React.useState(loadTreeWidth);
  const [split, setSplitState] = React.useState(() => {
    try {
      return localStorage.getItem("sp.diffLayout") === "split";
    } catch {
      return false;
    }
  });
  const setSplit = (v: boolean) => {
    setSplitState(v);
    try {
      localStorage.setItem("sp.diffLayout", v ? "split" : "inline");
    } catch {
      /* ignore */
    }
  };

  const files = React.useMemo(() => treeOrder((fileSet.data?.files ?? []).filter((f) => matchesFileFilter(f.path, filter))), [fileSet.data, filter]);
  const buckets = React.useMemo(() => bucketThreads(threads, new Set((fileSet.data?.files ?? []).map((f) => f.path))), [threads, fileSet.data]);
  const tree = React.useMemo(() => flattenTree(buildTree(files), collapsed), [files, collapsed]);
  const shown = selected ? files.filter((f) => f.path === selected) : files;
  // Infinite scroll over the diffs: only the first files are mounted (and fetch their content); more follow on scroll.
  const paging = useIncremental(shown.length, 8, `${selected}|${filter}|${resetKey}`);

  const treeRef = React.useRef<HTMLDivElement>(null);
  const viewerRef = React.useRef<HTMLDivElement>(null);
  const inView = useFileInView(viewerRef, `${shown.length}|${paging.limit}|${!!fileSet.data}`);
  // Keep the highlighted file visible in a long tree.
  React.useEffect(() => {
    const tree = treeRef.current;
    const node = inView && tree ? tree.querySelector<HTMLElement>(`[data-path="${CSS.escape(inView)}"]`) : null;
    if (!tree || !node) return;
    const t = tree.getBoundingClientRect();
    const n = node.getBoundingClientRect();
    if (n.top < t.top) tree.scrollTop -= t.top - n.top + 24;
    else if (n.bottom > t.bottom) tree.scrollTop += n.bottom - t.bottom + 24;
  }, [inView]);

  const clampWidth = (w: number, container: number) => Math.round(Math.min(Math.max(w, TREE_MIN), Math.max(TREE_MIN, container - 240)));
  const saveWidth = (w: number) => {
    try {
      localStorage.setItem(TREE_WIDTH_KEY, String(w));
    } catch {
      /* ignore */
    }
  };
  const onResizeDown = (e: React.PointerEvent<HTMLDivElement>) => {
    const handle = e.currentTarget;
    const container = handle.parentElement!.getBoundingClientRect();
    handle.setPointerCapture(e.pointerId);
    let latest = treeWidth;
    const move = (ev: PointerEvent) => {
      latest = clampWidth(ev.clientX - container.left, container.width);
      setTreeWidth(latest);
    };
    const up = () => {
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("pointerup", up);
      handle.removeEventListener("pointercancel", up);
      saveWidth(latest);
    };
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", up);
    handle.addEventListener("pointercancel", up);
    e.preventDefault();
  };
  const onResizeKey = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const step = e.shiftKey ? 50 : 15;
    const container = e.currentTarget.parentElement!.getBoundingClientRect().width;
    const next = e.key === "ArrowLeft" ? treeWidth - step : e.key === "ArrowRight" ? treeWidth + step : undefined;
    if (next === undefined) return;
    e.preventDefault();
    const w = clampWidth(next, container);
    setTreeWidth(w);
    saveWidth(w);
  };

  return (
    <div>
      <div className="sp-filebar">
        {toolbar}
        <input className="sp-input" placeholder="Filter files (!test excludes)" title="Space-separated terms; prefix a term with ! to hide matching files, e.g. src !test" value={filter} onChange={(e) => setFilter(e.target.value)} />
        <span className="sp-segment" role="group" aria-label="Diff layout">
          <button className={!split ? "active" : ""} onClick={() => setSplit(false)} title="Show old and new lines in one column">Inline</button>
          <button className={split ? "active" : ""} onClick={() => setSplit(true)} title="Show old and new side by side">Side by side</button>
        </span>
        <span className="count">{files.length} changed files</span>
        {info}
        <span style={{ flex: 1 }} />
        {nativeFilesUrl && (
          <a href={nativeFilesUrl} target="_blank" rel="noreferrer" style={{ fontSize: 12 }}>
            Open in Azure DevOps
          </a>
        )}
      </div>

      <ErrorBanner error={fileSet.error} />
      {fileSet.loading && <Spinner text={fileSet.data?.files.length ? `Loaded ${fileSet.data.files.length} changed files, loading more...` : "Loading..."} />}

      {fileSet.data && (
        <div
          className={`sp-files ${contained ? "contained" : ""}`}
          style={{ ...(contained ? { height: containedHeight() } : {}), ["--sp-tree-w" as string]: `${treeWidth}px` }}
        >
          <div className="tree" role="tree" ref={treeRef}>
            <div className={`node ${!selected ? "sel" : ""}`} onClick={() => setSelected(undefined)}>
              <strong>{pr.repositoryName}</strong>
            </div>
            {tree.map(({ node, depth }) => {
              const isFile = !!node.file;
              const count = isFile ? (buckets.byFile.get(node.path)?.length ?? 0) : 0;
              const active = isFile ? node.file!.path === inView : collapsed.has(node.path) && !!inView?.startsWith(node.path + "/");
              return (
                <div
                  key={node.path}
                  role="treeitem"
                  aria-current={isFile && active ? "location" : undefined}
                  data-path={isFile ? node.file!.path : undefined}
                  className={`node ${selected === node.path ? "sel" : ""} ${active ? (isFile ? "active" : "has-active") : ""}`}
                  style={{ paddingLeft: 8 + depth * 14 }}
                  onClick={() => {
                    if (isFile) setSelected(node.path);
                    else setCollapsed((c) => { const n = new Set(c); n.has(node.path) ? n.delete(node.path) : n.add(node.path); return n; });
                  }}
                >
                  {isFile ? <span className={`ct ${changeLetter(node.file!.changeType)}`}>{changeLetter(node.file!.changeType)}</span> : <span className="ct">{collapsed.has(node.path) ? "▸" : "▾"}</span>}
                  <span>{node.name}</span>
                  {count > 0 && <span className="cnt">💬 {count}</span>}
                </div>
              );
            })}
          </div>

          <div
            className="resizer"
            role="separator"
            aria-orientation="vertical"
            aria-label="Resize file list"
            tabIndex={0}
            title="Drag to resize the file list"
            onPointerDown={onResizeDown}
            onKeyDown={onResizeKey}
            onDoubleClick={() => { setTreeWidth(TREE_DEFAULT); saveWidth(TREE_DEFAULT); }}
          />

          <div className="viewer" ref={viewerRef}>
            {showInheritedComments && buckets.inherited.length > 0 && (
              <div className="sp-card sp-inherited">
                <div className="head" onClick={() => setShowInherited((s) => !s)}>
                  {showInherited ? "▾" : "▸"} Comments on inherited changes ({buckets.inherited.length})
                  <span className="sp-muted" style={{ fontWeight: 400 }}> - on files that belong to the parent PR</span>
                </div>
                {showInherited && buckets.inherited.map((t) => <ThreadView key={t.id} pr={pr} thread={t} onChanged={onChanged} />)}
              </div>
            )}
            {shown.length === 0 && <div className="sp-muted" style={{ padding: 30, textAlign: "center" }}>No changes in this view.</div>}
            {shown.slice(0, paging.limit).map((f) => (
              <DiffFile
                key={`${f.path}:${fileSet.data!.baseSha}:${fileSet.data!.headSha}`}
                pr={pr}
                file={f}
                set={fileSet.data!}
                iterationId={iterationId}
                split={split}
                threads={buckets.byFile.get(f.path) ?? []}
                onChanged={onChanged}
              />
            ))}
            {paging.hasMore && <MoreSentinel onVisible={paging.more} version={paging.limit} label={`Showing ${paging.limit} of ${shown.length} files, scroll for more...`} />}
          </div>
        </div>
      )}
    </div>
  );
}

/** A code line; syntax-highlighted when the file type is known (the HTML comes from highlight.js, which escapes the source). */
function CodeCell({ row, oldHtml, newHtml }: { row: DiffRow; oldHtml?: string[]; newHtml?: string[] }) {
  const html = row.type === "delete" ? oldHtml?.[(row.oldLine ?? 0) - 1] : newHtml?.[(row.newLine ?? 0) - 1];
  return html === undefined ? <td className="code">{row.text}</td> : <td className="code" dangerouslySetInnerHTML={{ __html: html }} />;
}

interface SplitPair {
  left?: DiffRow;
  right?: DiffRow;
  gap?: DiffRow;
}

/** Lines up removed and added lines side by side: a run of deletes is paired with the adds that follow it. */
function pairRows(rows: DiffRow[]): SplitPair[] {
  const out: SplitPair[] = [];
  for (let i = 0; i < rows.length; ) {
    const r = rows[i];
    if (r.type === "gap") {
      out.push({ gap: r });
      i++;
    } else if (r.type === "delete") {
      const dels: DiffRow[] = [];
      while (i < rows.length && rows[i].type === "delete") dels.push(rows[i++]);
      const adds: DiffRow[] = [];
      while (i < rows.length && rows[i].type === "add") adds.push(rows[i++]);
      for (let k = 0; k < Math.max(dels.length, adds.length); k++) out.push({ left: dels[k], right: adds[k] });
    } else if (r.type === "add") {
      out.push({ right: r });
      i++;
    } else {
      out.push({ left: r, right: r });
      i++;
    }
  }
  return out;
}

function SideCell({ row, side, oldHtml, newHtml }: { row?: DiffRow; side: "old" | "new"; oldHtml?: string[]; newHtml?: string[] }) {
  if (!row) return <td className="code empty" />;
  const cls = row.type === "context" ? "code" : `code ${row.type}`;
  const html = side === "old" ? oldHtml?.[(row.oldLine ?? 0) - 1] : newHtml?.[(row.newLine ?? 0) - 1];
  return html === undefined ? <td className={cls}>{row.text}</td> : <td className={cls} dangerouslySetInnerHTML={{ __html: html }} />;
}

function DiffFile({ pr, file, set, iterationId, threads, onChanged, split }: {
  split?: boolean;
  pr: PrInfo;
  file: FileEntry;
  set: FileSet;
  /** Undefined = read-only (e.g. a single commit): no comment buttons. */
  iterationId?: number;
  threads: GitPullRequestCommentThread[];
  onChanged: () => void;
}) {
  const service = useService();
  const [open, setOpen] = React.useState(true);
  const [expanded, setExpanded] = React.useState(new Set<number>());
  const [composeAt, setComposeAt] = React.useState<DiffRow>();
  const viewedKey = `sp.viewed:${pr.id}:${file.path}:${file.newObjectId ?? "deleted"}`;
  const [viewed, setViewed] = React.useState(() => {
    try {
      return localStorage.getItem(viewedKey) === "1";
    } catch {
      return false;
    }
  });
  const toggleViewed = (v: boolean) => {
    setViewed(v);
    try {
      v ? localStorage.setItem(viewedKey, "1") : localStorage.removeItem(viewedKey);
    } catch {
      /* ignore */
    }
    if (v) setOpen(false);
  };

  const content = useAsync(async () => {
    const isAdd = (file.changeType & 1) !== 0;
    const isDelete = (file.changeType & 16) !== 0;
    const oldPath = file.originalPath || file.path;
    const [oldText, newText] = await Promise.all([
      isAdd ? Promise.resolve("") : service.getFileText(pr.repositoryId, oldPath, set.baseSha),
      isDelete ? Promise.resolve("") : service.getFileText(pr.repositoryId, file.path, set.headSha)
    ]);
    const language = languageForPath(file.path);
    return {
      oldText,
      newText,
      full: buildDiffRows(oldText, newText, -1),
      collapsed: buildDiffRows(oldText, newText, 3),
      newLines: newText.split(/\r?\n/),
      // Syntax-highlighted HTML per line of each version (undefined for unknown or very large files).
      oldHtml: highlightLines(oldText, language),
      newHtml: highlightLines(newText, language)
    };
  }, [file.path, set.baseSha, set.headSha]);

  const result = content.data;
  const rows = React.useMemo(() => {
    if (!result) return [];
    const out: DiffRow[] = [];
    for (const r of result.collapsed.rows) {
      if (r.type === "gap" && r.gapStartNew !== undefined && expanded.has(r.gapStartNew)) out.push(...expandGap(r, result.full.rows));
      else out.push(r);
    }
    return out;
  }, [result, expanded]);
  // Rows are windowed too: a large file shows its first screenfuls and grows on scroll, up to the hard cap.
  const rowPaging = useIncremental(Math.min(rows.length, MAX_ROWS), ROW_STEP, result);
  const visible = React.useMemo(() => rows.slice(0, Math.min(rowPaging.limit, MAX_ROWS)), [rows, rowPaging.limit]);
  const truncated = rows.length > MAX_ROWS && rowPaging.limit >= MAX_ROWS;
  const placed = React.useMemo(() => placeThreads(threads, visible), [threads, visible]);

  const submit = async (row: DiffRow, text: string) => {
    if (iterationId === undefined) return;
    const latestIterations = await service.getIterations(pr.repositoryId, pr.id);
    const latest = latestIterations[latestIterations.length - 1];
    if (latest.sourceRefCommit?.commitId !== set.headSha) {
      throw new Error("This pull request was updated since the page was loaded. Refresh to review the latest version.");
    }
    let leftLines: string[] | undefined;
    if (row.type === "delete" && set.nativeBaseSha) {
      leftLines = (await service.getFileText(pr.repositoryId, file.originalPath || file.path, set.nativeBaseSha)).split(/\r?\n/);
    }
    const anchor = anchorForRow(row, rows, leftLines);
    const lineText = row.newLine ? result?.newLines[row.newLine - 1] : row.text;
    const payload = buildThreadPayload({ filePath: file.path, anchor, text, iterationId, changeTrackingId: file.changeTrackingId, lineLength: lineText?.length });
    if (payload) {
      await service.createThread(pr, payload as never);
    } else {
      // The native view has no such line, so a PR-level comment that names the location keeps the feedback visible.
      await service.createThread(pr, { comments: [{ parentCommentId: 0, content: fallbackComment(file.path, anchor, text, row.newLine ?? row.oldLine), commentType: 1 }], status: 1 } as never);
    }
    setComposeAt(undefined);
    onChanged();
  };

  return (
    <div className="sp-diff-file" data-path={file.path}>
      <div className="head">
        <span style={{ cursor: "pointer" }} onClick={() => setOpen((o) => !o)}>{open ? "▾" : "▸"}</span>
        <div>
          <div className="name">{fileName(file.path)} {result && <><span className="plus">+{result.full.added}</span> <span className="minus">-{result.full.removed}</span></>}</div>
          <div className="path">{dirName(file.path)}{file.originalPath && file.originalPath !== file.path ? ` (renamed from ${file.originalPath})` : ""}</div>
        </div>
        <span className="spacer" />
        <label className="sp-muted" style={{ fontSize: 12 }}>
          <input type="checkbox" checked={viewed} onChange={(e) => toggleViewed(e.target.checked)} /> Viewed
        </label>
      </div>
      {open && (
        <>
          {truncated && <div className="banner">Displayed content is truncated due to maximum viewable content limit.</div>}
          <ErrorBanner error={content.error} />
          {content.loading && <Spinner />}
          {placed.fileLevel.map((t) => <div key={t.id} style={{ padding: "6px 12px" }}><ThreadView pr={pr} thread={t} onChanged={onChanged} /></div>)}
          {result && split && (
            <table className="sp-diff split">
              <colgroup><col style={{ width: 46 }} /><col /><col style={{ width: 46 }} /><col /></colgroup>
              <tbody>
                {pairRows(visible).map((p, i) => {
                  if (p.gap) {
                    return (
                      <tr className="gap" key={`g${i}`} onClick={() => setExpanded((s) => new Set(s).add(p.gap!.gapStartNew!))}>
                        <td colSpan={4}>Show {p.gap.hidden} hidden lines</td>
                      </tr>
                    );
                  }
                  const line = p.right?.newLine;
                  const inline = line !== undefined && p.right?.type !== "delete" ? placed.inline.get(line) : undefined;
                  const target = p.right ?? p.left!;
                  return (
                    <React.Fragment key={i}>
                      <tr>
                        <td className={`num ${p.left && p.left.type !== "context" ? p.left.type : ""}`}>{p.left?.oldLine}</td>
                        <SideCell row={p.left} side="old" oldHtml={result.oldHtml} newHtml={result.newHtml} />
                        <td className={`num ${p.right && p.right.type !== "context" ? p.right.type : ""}`}>
                          {p.right?.newLine}
                          {iterationId !== undefined && <button className="plus-btn" title="Add a comment" onClick={() => setComposeAt(target)}>+</button>}
                        </td>
                        <SideCell row={p.right} side="new" oldHtml={result.oldHtml} newHtml={result.newHtml} />
                      </tr>
                      {inline && (
                        <tr className="threads">
                          <td colSpan={4}>
                            {inline.map((t) => <ThreadView key={t.id} pr={pr} thread={t} onChanged={onChanged} />)}
                          </td>
                        </tr>
                      )}
                      {composeAt === target && (
                        <tr className="threads">
                          <td colSpan={4}>
                            <Composer autoFocus submitLabel="Comment" onCancel={() => setComposeAt(undefined)} onSubmit={(t) => submit(target, t)} />
                          </td>
                        </tr>
                      )}
                    </React.Fragment>
                  );
                })}
              </tbody>
            </table>
          )}
          {result && !split && (
            <table className="sp-diff">
              <colgroup><col style={{ width: 46 }} /><col style={{ width: 46 }} /><col style={{ width: 16 }} /><col /></colgroup>
              <tbody>
                {visible.map((row, i) => {
                  if (row.type === "gap") {
                    return (
                      <tr className="gap" key={`g${i}`} onClick={() => setExpanded((s) => new Set(s).add(row.gapStartNew!))}>
                        <td colSpan={4}>Show {row.hidden} hidden lines</td>
                      </tr>
                    );
                  }
                  const line = row.newLine;
                  const inline = line !== undefined && row.type !== "delete" ? placed.inline.get(line) : undefined;
                  return (
                    <React.Fragment key={i}>
                      <tr className={row.type}>
                        <td className="num">{row.oldLine}</td>
                        <td className="num">
                          {row.newLine}
                          {iterationId !== undefined && <button className="plus-btn" title="Add a comment" onClick={() => setComposeAt(row)}>+</button>}
                        </td>
                        <td className="sign">{row.type === "add" ? "+" : row.type === "delete" ? "-" : ""}</td>
                        <CodeCell row={row} oldHtml={result.oldHtml} newHtml={result.newHtml} />
                      </tr>
                      {inline && (
                        <tr className="threads">
                          <td colSpan={4}>
                            {inline.map((t) => <ThreadView key={t.id} pr={pr} thread={t} onChanged={onChanged} />)}
                          </td>
                        </tr>
                      )}
                      {composeAt === row && (
                        <tr className="threads">
                          <td colSpan={4}>
                            {row.type === "delete" && <div className="sp-muted" style={{ fontSize: 11, marginBottom: 4 }}>Commenting on a removed line: it is attached to the nearest remaining line and quotes the removed text.</div>}
                            <Composer autoFocus submitLabel="Comment" onCancel={() => setComposeAt(undefined)} onSubmit={(t) => submit(row, t)} />
                          </td>
                        </tr>
                      )}
                    </React.Fragment>
                  );
                })}
              </tbody>
            </table>
          )}
          {result && rowPaging.hasMore && <MoreSentinel onVisible={rowPaging.more} version={rowPaging.limit} label="Loading more lines..." />}
        </>
      )}
    </div>
  );
}
