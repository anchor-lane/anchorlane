# Swagger UI 5.36.0

Unchanged files from the npm package `swagger-ui-dist`, served at `/docs/assets` so that the
`/docs` page loads no script from another site (a signed-in page holds a token). To update, take
the new version from npm, check its published hash, and replace the files:

```sh
v=5.36.0
curl -sSO https://registry.npmjs.org/swagger-ui-dist/-/swagger-ui-dist-$v.tgz
echo "sha512-$(openssl dgst -sha512 -binary swagger-ui-dist-$v.tgz | base64 -w0)"
curl -sS https://registry.npmjs.org/swagger-ui-dist/$v | jq -r .dist.integrity   # must be equal
tar xzf swagger-ui-dist-$v.tgz --strip-components=1 -C app/swagger_ui \
  package/swagger-ui-bundle.js package/swagger-ui.css package/favicon-32x32.png package/LICENSE package/NOTICE
```
