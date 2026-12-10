# SheetJS Community Edition

`xlsx-0.20.3.tgz` is the unmodified [SheetJS 0.20.3 release](https://cdn.sheetjs.com/xlsx-0.20.3/xlsx-0.20.3.tgz). The license is included in the archive. Keep the archive in Git so `npm ci` can install the pinned release without contacting the SheetJS CDN. The npm registry still serves the older release.

To update, download the new tarball from the [official distribution](https://docs.sheetjs.com/docs/getting-started/installation/nodejs/) and run `npm install --package-lock-only ./vendor/xlsx-<version>.tgz`. Remove the superseded archive and run the marketplace parser and tax withholding tests.
