# Changelog

## 0.5.0

- The file list in the viewer can be resized by dragging its right edge (arrow keys work too, double-click resets); the width is remembered
- Diffs can be shown inline or side by side; the choice is remembered
- Click a commit in the Updates or Commits tab to inspect what it changed, with the same file tree and diffs

## 0.4.0

- Code in the file diffs is syntax-highlighted like in an IDE (TypeScript/JavaScript, C#, Java, Python, Go, JSON, CSS, XML/HTML, YAML, SQL, shell and more), in light and dark themes; unknown file types and very large files stay plain

## 0.3.8

- The file filter can exclude files: prefix a term with `!` (for example `!test`, or `src !test`) to hide files whose path contains it; several terms must all match

## 0.3.7

- When the host serves an expired access token the extension now says so, with the time the host renews it, instead of showing TF400813

## 0.3.6

- Fixed: requests failing with TF400813 (unauthorized) after the page had been open for a while; the extension now asks the host for a new access token when the cached one has expired or is rejected

## 0.3.5

- Fixed: the reviewer search finds people by the first letters of their name (it uses the Graph subject query in the cloud; the Identities API only matched full names)

## 0.3.4

- Fixed: the reviewer search on the PR page works again (it uses the Identities API instead of the Identity Picker, which rejected the extension token)
- Fixed: file diffs no longer fail with TF400813 when the text request is rejected as anonymous; the file content is then requested as JSON

## 0.3.3

- Fixed: the diffs on the Files tab follow the same order as the file tree (folders before files at every level)

## 0.3.2

- The file tree highlights the diff that crosses the middle of the screen instead of the top, so short files between two long ones are no longer skipped

## 0.3.1

- Fixed: pull request links in the list, the stack map, the PR tabs and "All stacked pull requests" are real links again, so middle click, ctrl+click and "Open in new tab" work
- Fixed: the file tree on the Files tab stayed at the top of the page while the diffs scrolled (on the Stack tab of the native PR page the tree and diffs now scroll side by side)
- The file tree highlights the diff currently in view and scrolls to keep it visible

## 0.3.0

- The hub, the Stack tab and the "Open stacked review" action are now behind a native Azure DevOps preview feature,
  *Stacked Pull Requests*, which is on by default and can be switched off per user or for the whole organization
  or collection

## 0.2.0

- Added Azure DevOps Server 2022+ (on-prem) support: the manifest targets Server, URLs are built from the
  collection root the host reports instead of `dev.azure.com`, and REST calls drop to the highest API version
  the server accepts
- Identity search on Server also searches Active Directory
- Re-queuing a policy no longer throws when the server rejects it

## 0.1.4

- Fixed: the Stack tab on the native pull request page got narrower while loading (the iframe resize now keeps its width)
- The Stack tab now shows only the Files view, without the duplicated header, tabs and stack map

## 0.1.3

- Rewrote the README as a showcase page for the Marketplace and GitHub

## 0.1.2

- Fixed: README screenshots did not show on the Marketplace page (the images are now packaged with the extension)

## 0.1.1

- Fixed: the "This PR only" layer diff showed 0 changed files for stacked PRs (the commit-diff request was sent without its base and target commits)
- Fixed: diff colours in a light Azure DevOps theme on a dark OS (the palette now follows the host theme instead of the OS setting)
- Added a gap between the chips in the Stack column

## 0.1.0

Initial implementation.

- Stack list across all repositories of a project, with tabs (Active, Mine, Needs my review, Drafts, Completed), repository filter and search
- Stack detection: explicit (target = parent source), contained (shared commits) and manual parents; health states (in sync, parent ahead, parent merged, conflicts)
- PR review view modelled on the native page: Overview, Files, Updates, Commits
- "This PR only" layer diff and "All changes" diff, collapsible context, "Viewed" marks
- Inline comment threads (create, reply, edit, delete, like, status), comments on inherited changes grouped separately
- Votes (all five states), reviewers, tags, work items, policy evaluations and statuses, complete / auto-complete / abandon / publish
- Retarget and merge-order status helpers for stacks
- Hub page, PR tab and PR menu action contributions
- Progressive loading: pull request pages, changed-file pages and commit pages render as they arrive, long lists (stack list, files, diff lines, activity, updates, commits) use infinite scroll, and the PR view no longer waits for stack detection
