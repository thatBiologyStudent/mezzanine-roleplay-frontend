# The catalog (Discover)

Settings → Addons has a **Discover** section: a curated list of addons users
can install with one click. It is read from `catalog.json` at the root of the
Mezzanine repository
(`thatBiologyStudent/mezzanine-roleplay-frontend`), fetched from
`raw.githubusercontent.com` and cached in the app for an hour.

## Getting listed

Apply in the **#addon-verification** forum on our
[Discord](https://discord.gg/xmERHKqrb5): one post per addon, with the
addon's name and id, the GitHub repo (with a release carrying the
`.mzaddon`), what it does, which permissions and sites it asks for and why,
and a screenshot. We review it against the checks below and add it to
`catalog.json`. You can also open a pull request on that repository adding
your entry yourself; link it in your post.

The file looks like this:

```json
{
  "version": 1,
  "addons": [
    {
      "id": "com.example.namegen",
      "name": "Name generator",
      "description": "Pick a genre and a count, get character names from your text AI.",
      "repo": "you/your-addon",
      "author": "Your name",
      "icon": "https://raw.githubusercontent.com/you/your-addon/main/icon.png",
      "tags": ["writing", "cards"]
    }
  ]
}
```

Entry fields and the limits the app enforces (invalid entries are dropped
silently, duplicates by `id` are removed):

| Field | Rules |
|---|---|
| `id` | Required. Same rule as the manifest id: lowercase reverse-domain, max 100 characters. Must match your manifest's id. |
| `name` | Required, max 100 characters. |
| `description` | Required (may be empty), max 500 characters. |
| `repo` | Required. `owner/repo` on GitHub; each part 1–100 characters of letters, digits, `_`, `.`, `-`; not `.` or `..`. Installing from the catalog is the same as typing this repo into "Add an addon". |
| `author` | Required, max 100 characters. |
| `icon` | Optional. Must be an `https://` URL, max 500 characters. |
| `verified` | Optional boolean. Shows a "Verified" badge. |
| `tags` | Optional. Up to 20 tags, each at most 40 characters. |

The document's `version` must be `1`; anything else and the whole catalog is
rejected as needing a newer Mezzanine. The file is at most 1 MB.

## The checks we ask for

Before a PR is merged, we look for:

- **Open source.** The `repo` must be a public repository with the addon's
  source in it, so users can read what they install.
- **A working release.** The latest release (tagged `v` + the manifest
  version) must build from that repository and install cleanly.
- **Permissions that fit the purpose.** The manifest asks only for what the
  addon visibly does — a name generator needs `llm.chat` and maybe
  `cards.write`, not your whole library.
- **A honest description.** What the catalog says is what the addon does.

## What "Verified" means

`verified: true` renders a "Verified" badge in Discover. It is a badge the
Mezzanine maintainers set after reviewing the addon against the checks above —
a human review, not a technical guarantee or a sandbox escape hatch. The
sandbox and the permission system apply to verified addons exactly as to any
other. If you are listed without the badge, that only means the review has not
happened yet.
