# project-2026-27T1-g3-t1

## CI

GitHub Actions runs CI on pull requests targeting `main` and pushes to `main`. It installs all npm workspaces, runs their tests, validates the CloudFormation templates, and builds the frontend. Changes to `shared/` run every package's
tests, including the frontend's Node.js tests. Packages without a test script are skipped.

To run the same checks locally, install Node.js 22 and Python 3.12, then run these commands from the repository root:

```sh
npm ci
npm test --workspaces --if-present
python -m pip install cfn-lint
cfn-lint "infrastructure/**/*.yaml"
npm run build --workspace frontend
```
