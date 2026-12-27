# ${{ values.name }}-gitops

Settings of the apps of team **${{ values.name }}** on Anchorlane. Argo CD deploys what is here.

- `dev/<app>/values.yaml`: settings that are not secret
- `dev/<app>/build.yaml`: how Anchorlane builds the app, if it does
- `prod/<app>/`: saved for prod

Anchorlane opens pull requests here, and commits new versions of the apps that it builds. Never put a
password here: everyone who can see this repository can read it.
