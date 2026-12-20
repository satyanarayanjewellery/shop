@AGENTS.md

## Development Workflow

- **Test before commit**: Always run `npm test` before every commit to verify changes pass all tests.
- **Version bump before release**: Run `npm run version:bump` before any release to increment version numbers across all shipped assets.
- **Deploy**: Deployment is done by pushing to the `main` branch (GitHub Pages).
- **Single settings file**: `shop-config.js` is the only settings file for the shop profile. Never hardcode contact details elsewhere.
- **Security**: Never commit secret API keys or credentials to the repository.