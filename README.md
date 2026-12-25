# winnick.io App Uploads

This branch only signs and uploads the winnick.io app. It has none of RivSpotter's site or app in it, and should never be merged into `main`.

It lives here because this repository has the App Store Connect key, and GitHub secrets can't be copied to another repository. The app's code is in [WinnickIO](https://github.com/ZakWinnick/WinnickIO/tree/main/app).

- Push a tag named `winnickio/setup-<n>` on this branch to register the app with Apple and check signing, without uploading.
- Push a tag named `winnickio/<version>-<n>` to upload to TestFlight for iPhone, iPad and Mac.
