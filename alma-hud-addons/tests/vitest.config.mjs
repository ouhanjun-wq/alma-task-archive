export default {
 cacheDir: './.test-cache',
 test: {
  include: ['electron/plugins/user-commit.test.ts','electron/plugins/isolation.test.ts',
    'electron/plugins/turnTransforms.test.ts','electron/plugins/statusBarManager.thread.test.ts','electron/send-dedupe.test.ts']
 }
}
