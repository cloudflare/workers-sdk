# @cloudflare/test-server

## 0.1.3

### Patch Changes

- [#17334](https://github.com/cloudflare/workers-sdk/pull/17334) [`265616b`](https://github.com/cloudflare/workers-sdk/commit/265616b3d5df034f0ee53faa7a8cb6279e349f6e) Thanks [@dependabot](https://github.com/apps/dependabot)! - Update `DEFAULT_COMPAT_DATE` to 2026-12-01

  Use the bundled workerd release's compatibility date by default when scaffolding new projects or when no compatibility date is configured.

- Updated dependencies [[`8a8df5c`](https://github.com/cloudflare/workers-sdk/commit/8a8df5cef5b970d6299ba147e63fe09df5117f92), [`265616b`](https://github.com/cloudflare/workers-sdk/commit/265616b3d5df034f0ee53faa7a8cb6279e349f6e), [`265616b`](https://github.com/cloudflare/workers-sdk/commit/265616b3d5df034f0ee53faa7a8cb6279e349f6e), [`77a77a1`](https://github.com/cloudflare/workers-sdk/commit/77a77a1200a53127f49ac37aaa5cd95f9f15cd36), [`1f95502`](https://github.com/cloudflare/workers-sdk/commit/1f955020e26e3ec7934d49587b8df21c0544bd62), [`1f95502`](https://github.com/cloudflare/workers-sdk/commit/1f955020e26e3ec7934d49587b8df21c0544bd62), [`9df88dc`](https://github.com/cloudflare/workers-sdk/commit/9df88dc2d2ef5351070b5b0cedb06f5c0121bb13)]:
  - miniflare@5.20261201.0-beta
  - @cloudflare/build-output-utils@1.0.0-rc.8
  - @cloudflare/config@1.0.0-rc.7

## 0.1.2

### Patch Changes

- [#17284](https://github.com/cloudflare/workers-sdk/pull/17284) [`5b6e6bf`](https://github.com/cloudflare/workers-sdk/commit/5b6e6bf27a5f3e2d5e16c09b7185f906bc55e7b4) Thanks [@dependabot](https://github.com/apps/dependabot)! - Update `DEFAULT_COMPAT_DATE` to 2026-11-29

  Use the bundled workerd release's compatibility date by default when scaffolding new projects or when no compatibility date is configured.

- Updated dependencies [[`7d57524`](https://github.com/cloudflare/workers-sdk/commit/7d57524dd15a711a4ad7ce24e631a61c6af2ba2a), [`97bb683`](https://github.com/cloudflare/workers-sdk/commit/97bb68318cda32718fc89d38072d1860d22afcdb), [`5b6e6bf`](https://github.com/cloudflare/workers-sdk/commit/5b6e6bf27a5f3e2d5e16c09b7185f906bc55e7b4), [`5b6e6bf`](https://github.com/cloudflare/workers-sdk/commit/5b6e6bf27a5f3e2d5e16c09b7185f906bc55e7b4), [`7d57524`](https://github.com/cloudflare/workers-sdk/commit/7d57524dd15a711a4ad7ce24e631a61c6af2ba2a), [`97bb683`](https://github.com/cloudflare/workers-sdk/commit/97bb68318cda32718fc89d38072d1860d22afcdb), [`a332568`](https://github.com/cloudflare/workers-sdk/commit/a33256830dc008a2b20195d9c08c95a46fa60eb7)]:
  - miniflare@5.20261129.0-beta
  - @cloudflare/config@1.0.0-rc.6
  - @cloudflare/build-output-utils@1.0.0-rc.7

## 0.1.1

### Patch Changes

- Updated dependencies [[`7072797`](https://github.com/cloudflare/workers-sdk/commit/7072797d13393c4f431c7c797f851f67442bd2ee), [`7217f26`](https://github.com/cloudflare/workers-sdk/commit/7217f26757df9e8f03b4212c40e9edab0c7b4f1d)]:
  - @cloudflare/build-output-utils@1.0.0-rc.6
  - miniflare@5.20261127.1-beta
  - @cloudflare/config@1.0.0-rc.5

## 0.1.0

### Minor Changes

- [#16798](https://github.com/cloudflare/workers-sdk/pull/16798) [`4b10c0f`](https://github.com/cloudflare/workers-sdk/commit/4b10c0f5a1d390095bac55c028f7df1929854747) Thanks [@edmundhung](https://github.com/edmundhung)! - Add `@cloudflare/test-server` for testing a project's production build

  Like Wrangler's `createTestHarness()`, `createTestServer()` runs your Workers in tests, but from the Build Output that `cf build` writes, so your tests exercise what you deploy. Remote bindings use the same credentials as cf.

  ```ts
  const server = createTestServer({ workers: [{ projectDir: "./" }] });
  await server.listen();
  const response = await server.fetch("/");
  ```

  This package is experimental and its API may change in minor versions.

### Patch Changes

- [#17220](https://github.com/cloudflare/workers-sdk/pull/17220) [`b89dfcf`](https://github.com/cloudflare/workers-sdk/commit/b89dfcf23a473860649138dd5641141d7569cca6) Thanks [@dependabot](https://github.com/apps/dependabot)! - Update `DEFAULT_COMPAT_DATE` to 2026-11-27

  Use the bundled workerd release's compatibility date by default when scaffolding new projects or when no compatibility date is configured.

- Updated dependencies [[`07d2051`](https://github.com/cloudflare/workers-sdk/commit/07d205105ff2667cbfe3babd52aa0ae38187cf80), [`b645124`](https://github.com/cloudflare/workers-sdk/commit/b6451243417e541f61f239c6275b20c59927b497), [`8d3e953`](https://github.com/cloudflare/workers-sdk/commit/8d3e9538d67c46cab48201c97e2fcdff7edf451f), [`b89dfcf`](https://github.com/cloudflare/workers-sdk/commit/b89dfcf23a473860649138dd5641141d7569cca6), [`b645124`](https://github.com/cloudflare/workers-sdk/commit/b6451243417e541f61f239c6275b20c59927b497), [`8d3e953`](https://github.com/cloudflare/workers-sdk/commit/8d3e9538d67c46cab48201c97e2fcdff7edf451f), [`b89dfcf`](https://github.com/cloudflare/workers-sdk/commit/b89dfcf23a473860649138dd5641141d7569cca6), [`b645124`](https://github.com/cloudflare/workers-sdk/commit/b6451243417e541f61f239c6275b20c59927b497), [`927f070`](https://github.com/cloudflare/workers-sdk/commit/927f070ee0589a2567a76f2000dcff60b1b3d2eb), [`43da328`](https://github.com/cloudflare/workers-sdk/commit/43da3289c5f715c03143d31fde6dc46b4d90b28b), [`e46c7c6`](https://github.com/cloudflare/workers-sdk/commit/e46c7c6a4c9c797f5d8f40827c9f2e4ef8e3fd6c)]:
  - miniflare@5.20261127.0-beta
  - @cloudflare/build-output-utils@1.0.0-rc.5
  - @cloudflare/config@1.0.0-rc.5
