import type { ApiDialect } from "../../../forge/api";

/**
 * Every named action a forge's connection offers, by group (docs/integrations.md,
 * "GitHub"). `R` reads, `C` changes, `S` sends something other people get, and
 * `U` is a removal, which starts off. Each line says what the action does and
 * the fields its body takes; its paths come from the dialect's routes.
 */
export type ForgeActionKind = "R" | "C" | "S" | "U";
export type ForgeGroup =
  | "code"
  | "code_changes"
  | "issues"
  | "pull_requests"
  | "merge_requests"
  | "actions"
  | "pipelines"
  | "releases"
  | "downloads"
  | "account"
  | "other";
export type ForgeCatalog = readonly {
  group: ForgeGroup;
  actions: Readonly<Record<string, readonly [ForgeActionKind, string]>>;
}[];

// i18n-exempt: words served to the crew, which stay English
const OTHER = {
  group: "other",
  actions: {
    other_read: [
      "R",
      "Any read no other action here names: GET or HEAD one path. JSON only, no GraphQL. A path another action owns is refused, naming that action.",
    ],
    other_change: [
      "C",
      "Any change no other action here names: POST, PATCH or PUT one path. A path another action owns is refused, naming that action. Merges and default-branch moves are refused; they use the merge card.",
    ],
    other_delete: [
      "U",
      "Any removal no other action here names: DELETE one path, or a path below. A path another action owns is refused, naming that action.",
    ],
  },
} as const satisfies ForgeCatalog[number];

// i18n-exempt: words served to the crew, which stay English
const GITHUB: ForgeCatalog = [
  {
    group: "code",
    actions: {
      list_repositories: [
        "R",
        "List repositories: the signed-in account's, a person's or an organization's.",
      ],
      get_repository: [
        "R",
        "Read one repository: its description, settings, default branch, topics or languages.",
      ],
      search_repositories: ["R", "Search all of GitHub's repositories by q."],
      list_branches: ["R", "List a repository's branches."],
      get_branch: ["R", "Read one branch and its newest commit."],
      list_commits: [
        "R",
        "List commits, filtered by sha, path, author, since or until, or search them by q.",
      ],
      get_commit: ["R", "Read one commit, its files and its changes."],
      compare_commits: ["R", "Compare two branches, tags or commits, as main...feature."],
      read_file: [
        "R",
        "Read one file at ref; content is base64. The path of a folder answers its list.",
      ],
      list_files: [
        "R",
        "List files: the top folder, a branch's whole tree with ?recursive=1, or a search of code by q.",
      ],
      list_tags: ["R", "List tags, or read one."],
    },
  },
  {
    group: "code_changes",
    actions: {
      create_repository: [
        "C",
        "Create a repository, from a template or as a fork too. body: name, description, private, auto_init.",
      ],
      update_repository_settings: [
        "C",
        "Change a repository's settings. body: description, homepage, private, has_issues, archived, delete_branch_on_merge; topics take names. The default branch stays the merge card's.",
      ],
      create_branch: [
        "C",
        "Create a branch. body: ref as refs/heads/{name}, and sha. A tag is other_change.",
      ],
      update_branch: [
        "C",
        "Point a branch at another commit (body: sha, force) or rename it (body: new_name). The default branch is refused.",
      ],
      commit_file: [
        "C",
        "Create or update one file as a commit. body: message, content in base64, branch, and sha of the file it replaces. Several files at once go through git/blobs, git/trees with base_tree, and git/commits, then update_branch. The default branch is refused.",
      ],
      delete_file: [
        "U",
        "Delete one file as a commit. body: message, sha, branch. The default branch is refused.",
      ],
      delete_branch: ["U", "Delete a branch. The default branch is refused."],
      delete_repository: [
        "U",
        "Delete a repository with everything in it. GitHub takes it only from a sign-in with its delete_repo permission, which this app's own sign-in does not ask for.",
      ],
    },
  },
  {
    group: "issues",
    actions: {
      list_issues: [
        "R",
        "List issues, filtered by state, labels, assignee, milestone or since. GitHub lists pull requests among them.",
      ],
      search_issues: ["R", "Search issues and pull requests by q."],
      get_issue: ["R", "Read one issue, its timeline, events, parent or sub-issues."],
      list_issue_comments: ["R", "Read the comments on an issue or a pull request's conversation."],
      list_labels: ["R", "List a repository's, an issue's or a milestone's labels."],
      list_milestones: ["R", "List milestones, or read one."],
      create_issue: ["C", "Open an issue. body: title, body, labels, assignees, milestone."],
      edit_issue: [
        "C",
        "Edit an issue's title, body, milestone or type, or lock its conversation. Its state, people and labels have their own actions. A pull request's number is taken too.",
      ],
      close_issue: [
        "C",
        "Close an issue. body: state_reason completed, not_planned or duplicate; state closed is filled in. A pull request's number is taken too.",
      ],
      reopen_issue: ["C", "Open a closed issue again; state open is filled in."],
      add_issue_labels: ["C", "Add labels to an issue or pull request. body: labels."],
      remove_issue_label: ["C", "Take one label, or every label, off an issue or pull request."],
      assign_issue: [
        "C",
        "Assign people to an issue, or take them off with DELETE. body: assignees.",
      ],
      create_label: ["C", "Create a label. body: name, color, description."],
      create_milestone: ["C", "Create a milestone. body: title, description, due_on."],
      edit_comment: ["C", "Edit a comment on an issue, a pull request or a commit. body: body."],
      comment_on_issue: [
        "S",
        "Comment on an issue or in a pull request's conversation. body: body.",
      ],
      delete_comment: ["U", "Delete a comment on an issue, a pull request or a commit."],
    },
  },
  {
    group: "pull_requests",
    actions: {
      list_pull_requests: [
        "R",
        "List pull requests, filtered by state, head or base, or those holding a commit.",
      ],
      get_pull_request: ["R", "Read one pull request, its commits, or whether it was merged."],
      list_pull_request_files: ["R", "List the files a pull request changes, with their changes."],
      list_reviews: ["R", "Read a pull request's reviews and who was asked for one."],
      list_review_comments: ["R", "Read the comments on a pull request's lines."],
      list_checks: ["R", "Read the checks and statuses on a commit or branch."],
      create_pull_request: ["C", "Open a pull request. body: title, head, base, body, draft."],
      edit_pull_request: [
        "C",
        "Edit a pull request's title, body or base, or close and reopen it. body: title, body, base, state. It never merges.",
      ],
      request_reviewers: [
        "S",
        "Ask people or teams for a review, or withdraw it with DELETE. body: reviewers, team_reviewers.",
      ],
      submit_review: [
        "S",
        "Write, send or dismiss a review. body: event APPROVE, REQUEST_CHANGES or COMMENT, body, comments. Without event it stays a draft.",
      ],
      reply_to_review_comment: [
        "S",
        "Comment on a line of a pull request, or answer such a comment. body: body, and for a new one commit_id, path, line.",
      ],
    },
  },
  {
    group: "actions",
    actions: {
      list_workflows: ["R", "List a repository's workflows, or read one."],
      list_workflow_runs: [
        "R",
        "List workflow runs, filtered by branch, status, event or head_sha.",
      ],
      get_workflow_run: ["R", "Read one workflow run, an earlier attempt or what it waits for."],
      list_run_jobs: ["R", "List a run's jobs and steps, or read one job."],
      list_run_artifacts: ["R", "List the artifacts a run kept."],
      start_workflow: [
        "C",
        "Start a workflow. body: ref, inputs; a repository dispatch takes event_type, client_payload.",
      ],
      rerun_workflow: ["C", "Run a workflow run, its failed jobs or one job again."],
      cancel_workflow_run: ["C", "Cancel a workflow run."],
      enable_workflow: ["C", "Turn a workflow on."],
      disable_workflow: ["C", "Turn a workflow off."],
      delete_workflow_run: ["U", "Delete a workflow run and its logs."],
    },
  },
  {
    group: "releases",
    actions: {
      list_releases: ["R", "List a repository's releases."],
      get_release: ["R", "Read one release by id or tag, the latest one, or its files."],
      create_release: [
        "C",
        "Draft a release. body: tag_name, target_commitish, name, body, prerelease; draft true is filled in.",
      ],
      edit_release: [
        "C",
        "Edit a release's words, tag or a file's name. body: name, body, tag_name, prerelease.",
      ],
      publish_release: [
        "C",
        "Publish a draft release; draft false is filled in. With POST it creates a release and publishes it at once, with body: tag_name, name, body.",
      ],
      delete_release: ["U", "Delete a release. Its tag stays."],
    },
  },
  {
    group: "account",
    actions: {
      get_me: ["R", "Read the signed-in account."],
      list_notifications: ["R", "List the account's notifications."],
      list_organizations: ["R", "List the account's organizations, or read one."],
      list_teams: ["R", "List teams and their members."],
      list_actions_variables: [
        "R",
        "List the names of GitHub Actions variables, never their values.",
      ],
      list_actions_secret_names: [
        "R",
        "List the names of secrets. GitHub never tells their values.",
      ],
      list_webhooks: ["R", "List a repository's or an organization's webhooks."],
      list_rulesets: ["R", "Read rulesets, branch protection and the rules on a branch."],
      list_collaborators: [
        "R",
        "List who can reach a repository, its open invitations or an organization's members.",
      ],
      list_security_alerts: [
        "R",
        "List Dependabot, code scanning and secret scanning alerts. A found secret itself is left out.",
      ],
      mark_notifications_read: [
        "C",
        "Mark notifications read, or one thread done. body: last_read_at, read.",
      ],
      set_actions_variable: [
        "C",
        "Create or change a GitHub Actions variable. body: name, value. The answer leaves the value out.",
      ],
      change_rulesets: ["C", "Create, change or remove a ruleset or a branch's protection."],
      change_collaborators: [
        "S",
        "Invite someone to a repository, change their role or take them out. body: permission.",
      ],
    },
  },
  OTHER,
];

// i18n-exempt: words served to the crew, which stay English
const GITLAB: ForgeCatalog = [
  {
    group: "code",
    actions: {
      list_projects: [
        "R",
        "List projects: the account's with ?membership=true, a person's or a group's.",
      ],
      get_project: [
        "R",
        "Read one project. An id is its number or its path with %2F, as in group%2Fproject.",
      ],
      search_projects: [
        "R",
        "Find projects by name with ?search=, or with /search?scope=projects&search=.",
      ],
      list_branches: ["R", "List a project's branches."],
      get_branch: ["R", "Read one branch and its newest commit."],
      list_commits: ["R", "List commits, filtered by ref_name, path, since or until."],
      get_commit: ["R", "Read one commit, its changes, comments or statuses."],
      compare_commits: ["R", "Compare two branches, tags or commits with from and to."],
      read_file: [
        "R",
        "Read one file at ref; content is base64. The file's path is one segment, with %2F.",
      ],
      list_files: ["R", "List a folder's files with path, ref and recursive, or search code."],
      list_tags: ["R", "List tags, or read one."],
    },
  },
  {
    group: "code_changes",
    actions: {
      create_project: [
        "C",
        "Create a project, or fork one. body: name, path, namespace_id, visibility.",
      ],
      update_project_settings: [
        "C",
        "Change a project's settings, archive it or bring it back. body: name, description, visibility. The default branch stays the merge card's.",
      ],
      create_branch: ["C", "Create a branch. body: branch, ref."],
      commit_files: [
        "C",
        "Create, update or move files as one commit. body: branch, commit_message, actions with action, file_path and content; or one file by its own path. Name the method for a file's own path: POST creates, PUT updates. The default branch is refused.",
      ],
      delete_file: [
        "U",
        "Delete files as a commit. body: branch, commit_message; or a commit whose actions all delete. The default branch is refused.",
      ],
      delete_branch: ["U", "Delete a branch, or every merged one. The default branch is refused."],
      delete_project: ["U", "Delete a project with everything in it."],
    },
  },
  {
    group: "issues",
    actions: {
      list_issues: ["R", "List issues, filtered by state, labels, assignee_id or milestone."],
      search_issues: ["R", "Find issues by their words with ?search=."],
      get_issue: ["R", "Read one issue, its links or the merge requests about it."],
      list_issue_notes: ["R", "Read the comments on an issue."],
      list_labels: ["R", "List a project's or a group's labels."],
      list_milestones: ["R", "List milestones, or read one."],
      create_issue: [
        "C",
        "Open an issue. body: title, description, labels, assignee_ids, milestone_id.",
      ],
      edit_issue: [
        "C",
        "Edit an issue's title, description, due date or milestone. Its state, people and labels have their own actions.",
      ],
      close_issue: ["C", "Close an issue; state_event close is filled in."],
      reopen_issue: ["C", "Open a closed issue again; state_event reopen is filled in."],
      add_issue_labels: ["C", "Add labels to an issue. body: add_labels, separated by commas."],
      remove_issue_label: [
        "C",
        "Take labels off an issue. body: remove_labels, separated by commas.",
      ],
      assign_issue: [
        "C",
        "Set who an issue is assigned to. body: assignee_ids; 0 takes everyone off.",
      ],
      create_label: ["C", "Create a label. body: name, color, description."],
      create_milestone: ["C", "Create a milestone. body: title, description, due_date."],
      edit_note: ["C", "Edit a comment on an issue or merge request. body: body."],
      comment_on_issue: ["S", "Comment on an issue, or answer in a thread on it. body: body."],
      delete_note: ["U", "Delete a comment on an issue or merge request."],
    },
  },
  {
    group: "merge_requests",
    actions: {
      list_merge_requests: [
        "R",
        "List merge requests, filtered by state, author_id or source_branch, or search them.",
      ],
      get_merge_request: [
        "R",
        "Read one merge request, its commits, people or the issues it closes.",
      ],
      list_merge_request_changes: [
        "R",
        "List the files a merge request changes, with their changes.",
      ],
      list_merge_request_discussions: ["R", "Read the threads and comments on a merge request."],
      list_merge_request_approvals: [
        "R",
        "Read who approved a merge request and which approvals it needs.",
      ],
      list_merge_request_pipelines: ["R", "List the pipelines of a merge request."],
      create_merge_request: [
        "C",
        "Open a merge request. body: source_branch, target_branch, title, description.",
      ],
      edit_merge_request: [
        "C",
        "Edit a merge request's title, description, target branch, labels or state. Reviewers have their own action. It never merges.",
      ],
      resolve_discussion: [
        "C",
        "Mark a thread on a merge request resolved or open. body: resolved.",
      ],
      request_reviewers: [
        "S",
        "Set who is asked to review a merge request. body: reviewer_ids, the whole list.",
      ],
      approve_merge_request: ["S", "Approve a merge request, or take the approval back."],
      comment_on_merge_request: [
        "S",
        "Comment on a merge request, open a thread on a line, or send draft comments. body: body, position.",
      ],
      reply_to_discussion: ["S", "Answer in a thread on a merge request. body: body."],
    },
  },
  {
    group: "pipelines",
    actions: {
      list_pipelines: ["R", "List pipelines, filtered by ref, status or sha."],
      get_pipeline: ["R", "Read one pipeline or its test report."],
      list_pipeline_jobs: ["R", "List a pipeline's jobs, or read one job."],
      list_pipeline_schedules: ["R", "List pipeline schedules. Their variables show names only."],
      start_pipeline: [
        "C",
        "Start a pipeline on a branch, from a schedule or for a merge request. body: ref, variables.",
      ],
      retry_pipeline: ["C", "Run a pipeline's failed jobs again."],
      cancel_pipeline: ["C", "Cancel a pipeline or one of its jobs."],
      retry_job: ["C", "Run one job again."],
      start_manual_job: ["C", "Start a job that waits to be started by hand."],
      delete_pipeline: ["U", "Delete a pipeline with its jobs and logs."],
    },
  },
  {
    group: "releases",
    actions: {
      list_releases: ["R", "List a project's or a group's releases."],
      get_release: ["R", "Read one release by its tag, or its links."],
      create_release: [
        "C",
        "Create a release, which GitLab publishes at once. body: tag_name, ref, name, description.",
      ],
      edit_release: ["C", "Edit a release's words or its links. body: name, description."],
      delete_release: ["U", "Delete a release. Its tag stays."],
    },
  },
  {
    group: "account",
    actions: {
      get_me: ["R", "Read the signed-in account."],
      list_todos: ["R", "List the account's to-do items."],
      list_groups: ["R", "List groups, or read one."],
      list_variable_names: ["R", "List the names of CI/CD variables, never their values."],
      list_webhooks: ["R", "List a project's or a group's webhooks."],
      list_protected_branches: ["R", "List protected branches and who may push to them."],
      list_members: ["R", "List who can reach a project or group, and open invitations."],
      mark_todo_done: ["C", "Mark one to-do item, or all of them, done."],
      set_variable: [
        "C",
        "Create or change a CI/CD variable. body: key, value, masked, protected. The answer leaves the value out.",
      ],
      change_protected_branches: [
        "C",
        "Protect a branch, change its protection or remove it. body: name, push_access_level, merge_access_level.",
      ],
      change_members: [
        "S",
        "Invite someone, change their role or take them out, or share with a group. body: user_id, access_level.",
      ],
    },
  },
  OTHER,
];

const CLOUD_ONLY = new Set<ForgeGroup>(["issues", "pipelines", "downloads"]);
const CLOUD_ONLY_ACTIONS = new Set(["list_variable_names", "set_variable"]);

// i18n-exempt: words served to the crew, which stay English
const BITBUCKET: ForgeCatalog = [
  {
    group: "code",
    actions: {
      list_repositories: ["R", "List repositories, with ?role=member for the account's own."],
      get_repository: ["R", "Read one repository."],
      search_repositories: [
        "R",
        'Find repositories in a workspace with ?q=, such as name~"notes".',
      ],
      list_branches: ["R", "List a repository's branches."],
      get_branch: ["R", "Read one branch and its newest commit."],
      list_commits: ["R", "List commits, of one branch or one file too."],
      get_commit: ["R", "Read one commit or its comments."],
      compare_commits: ["R", "Compare two branches or commits, as feature..main."],
      read_file: ["R", "Read one file at a commit or branch."],
      list_files: [
        "R",
        "List a folder's files; its path ends with /. Or search a workspace's code with search_query.",
      ],
      list_tags: ["R", "List tags, or read one."],
    },
  },
  {
    group: "code_changes",
    actions: {
      create_repository: ["C", "Create a repository, or fork one. body: scm, is_private, project."],
      update_repository_settings: [
        "C",
        "Change a repository's settings. body: description, is_private. The main branch stays the merge card's.",
      ],
      create_branch: ["C", "Create a branch. body: name, target.hash."],
      commit_files: [
        "C",
        "Create or update files as one commit. body: message, branch, and each file's path with its new content. The main branch is refused.",
      ],
      delete_branch: ["U", "Delete a branch. The main branch is refused."],
      delete_repository: ["U", "Delete a repository with everything in it."],
    },
  },
  {
    group: "issues",
    actions: {
      list_issues: ["R", "List issues, filtered with ?q=."],
      get_issue: ["R", "Read one issue or its changes."],
      list_issue_comments: ["R", "Read the comments on an issue."],
      create_issue: ["C", "Open an issue. body: title, content.raw, kind, priority."],
      edit_issue: [
        "C",
        "Edit an issue, its state and assignee included. body: title, content.raw, state, assignee.",
      ],
      comment_on_issue: ["S", "Comment on an issue. body: content.raw."],
    },
  },
  {
    group: "pull_requests",
    actions: {
      list_pull_requests: ["R", "List pull requests, filtered with ?state=."],
      get_pull_request: ["R", "Read one pull request, its commits or activity."],
      list_pull_request_files: ["R", "List the files a pull request changes, or its diff."],
      list_pull_request_comments: ["R", "Read the comments and tasks on a pull request."],
      list_build_statuses: ["R", "Read the build statuses on a pull request or commit."],
      create_pull_request: [
        "C",
        "Open a pull request. body: title, source.branch.name, destination.branch.name, description, reviewers.",
      ],
      edit_pull_request: [
        "C",
        "Edit a pull request's title, description or destination. Reviewers sent along must be the ones it has. It never merges.",
      ],
      decline_pull_request: ["C", "Decline a pull request, which closes it unmerged."],
      request_reviewers: [
        "S",
        "Set who reviews a pull request. body: reviewers, the whole list; other fields sent along must be as they are.",
      ],
      approve_pull_request: ["S", "Approve a pull request, or take the approval back."],
      request_changes: ["S", "Ask for changes on a pull request, or take that back."],
      comment_on_pull_request: [
        "S",
        "Comment on a pull request or one of its lines. body: content.raw, inline.",
      ],
      reply_to_comment: ["S", "Answer a comment on a pull request. body: content.raw, parent.id."],
      delete_comment: ["U", "Delete a comment on a pull request or an issue."],
    },
  },
  {
    group: "pipelines",
    actions: {
      list_pipelines: ["R", "List pipelines, newest first with ?sort=-created_on."],
      get_pipeline: ["R", "Read one pipeline."],
      list_pipeline_steps: ["R", "List a pipeline's steps, or read one."],
      start_pipeline: ["C", "Start a pipeline. body: target, variables."],
      stop_pipeline: ["C", "Stop a running pipeline."],
    },
  },
  {
    group: "downloads",
    actions: {
      list_downloads: ["R", "List the files in a repository's Downloads."],
      upload_download: [
        "C",
        "Put a file of the task's working copy in a repository's Downloads. file: its path in the working copy. Only a crewmate has one to send. A file of the same name there is replaced.",
      ],
      delete_download: ["U", "Delete a file from a repository's Downloads."],
    },
  },
  {
    group: "account",
    actions: {
      get_me: ["R", "Read the signed-in account."],
      list_workspaces: ["R", "List workspaces and their projects."],
      list_webhooks: ["R", "List a repository's or a workspace's webhooks."],
      list_variable_names: ["R", "List the names of pipeline variables, never their values."],
      list_branch_restrictions: ["R", "List the restrictions on a repository's branches."],
      set_variable: [
        "C",
        "Create or change a pipeline variable. body: key, value, secured. The answer leaves the value out.",
      ],
      change_branch_restrictions: [
        "C",
        "Create, change or remove a restriction on branches. body: kind, pattern, users.",
      ],
    },
  },
  OTHER,
];

/** What a Data Center server's fields are called where they differ from Bitbucket Cloud's. */
// i18n-exempt: words served to the crew, which stay English
const DATA_CENTER_WORDS: Readonly<Record<string, string>> = {
  list_repositories:
    "List repositories, with ?permission=REPO_WRITE for those the account may change.",
  search_repositories: "Find repositories by name with ?name=.",
  list_branches: "List a repository's branches, or find some with ?filterText=.",
  get_branch:
    "Read the default branch, or the branches holding a commit. Any other branch is found by list_branches with ?filterText=.",
  list_commits: "List commits, filtered with until, since or path.",
  compare_commits: "Compare two branches or commits with from and to.",
  read_file: "Read one file with ?at= a branch or commit. The path of a folder answers its list.",
  list_files: "List a repository's files with ?at= a branch or commit.",
  create_repository: "Create a repository in a project, or fork one. body: name, scmId, forkable.",
  update_repository_settings:
    "Change a repository's settings. body: name, description, public. The default branch stays the merge card's.",
  create_branch: "Create a branch. body: name, startPoint.",
  commit_files:
    "Create or update one file as a commit. body: message, branch, content, and sourceCommitId of the version it replaces. The default branch is refused.",
  delete_branch: "Delete a branch. body: name as refs/heads/{name}. The default branch is refused.",
  list_pull_requests:
    "List pull requests: a repository's, filtered with ?state=, or the account's.",
  get_pull_request: "Read one pull request, its commits, people or whether it can merge.",
  create_pull_request: "Open a pull request. body: title, description, fromRef, toRef, reviewers.",
  edit_pull_request:
    "Edit a pull request's title, description or target. body: version, and every field to keep: the server clears what is left out. Reviewers sent along must be the ones it has. It never merges.",
  decline_pull_request: "Decline a pull request, which closes it unmerged. body: version.",
  request_reviewers:
    "Ask one person for a review with POST participants (body: user.name, role REVIEWER), or set the whole list with PUT (body: version, reviewers, title); other fields sent along must be as they are.",
  approve_pull_request:
    "Approve a pull request, or take the approval back. body: status APPROVED or UNAPPROVED.",
  request_changes: "Mark a pull request as needing work. body: status NEEDS_WORK.",
  comment_on_pull_request: "Comment on a pull request or one of its lines. body: text, anchor.",
  reply_to_comment: "Answer a comment on a pull request. body: text, parent.id.",
  delete_comment: "Delete a comment, with ?version= its version.",
  get_me: "Read an account by its user slug, the signed-in one's included.",
  list_workspaces: "List the server's projects, or read one.",
  list_branch_restrictions: "List the restrictions on a repository's or project's branches.",
  change_branch_restrictions:
    "Create or remove a restriction on branches. body: type, matcher, users, groups.",
};

export const FORGE_CATALOGS: Record<ApiDialect, ForgeCatalog> = {
  github: GITHUB,
  gitlab: GITLAB,
  bitbucket: BITBUCKET,
  // A server has no issues, pipelines, Downloads or variables of its own.
  "bitbucket-data-center": BITBUCKET.filter(({ group }) => !CLOUD_ONLY.has(group)).map(
    ({ group, actions }) => ({
      group,
      actions: Object.fromEntries(
        Object.entries(actions)
          .filter(([name]) => !CLOUD_ONLY_ACTIONS.has(name))
          .map(([name, [kind, words]]) => [
            name,
            [kind, DATA_CENTER_WORDS[name] ?? words] as const,
          ]),
      ),
    }),
  ),
};
