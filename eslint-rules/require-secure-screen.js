/**
 * Warns when a screen imports a sensitive data module but never calls
 * useSecureScreen(). The hook blocks screenshots and screen recording
 * (see src/utils/secureScreen.ts).
 */

// Modules that expose sensitive data. Add new data-access modules here.
const SENSITIVE_MODULES = [
  /(^|\/)services\/medicalRecordService$/,
  /(^|\/)services\/keyBackupService$/,
  /(^|\/)hooks\/useWallet$/,
];

const HOOK_NAME = 'useSecureScreen';

module.exports = {
  rules: {
    'require-secure-screen': {
      meta: {
        type: 'suggestion',
        schema: [],
        messages: {
          missing:
            'This screen imports sensitive data ({{source}}) but never calls {{hook}}(). Call it to block screenshots and screen recording.',
        },
      },
      create(context) {
        const sensitiveImports = [];
        let callsHook = false;

        return {
          ImportDeclaration(node) {
            const source = String(node.source.value);
            if (SENSITIVE_MODULES.some((pattern) => pattern.test(source))) {
              sensitiveImports.push(node);
            }
          },
          CallExpression(node) {
            if (node.callee.type === 'Identifier' && node.callee.name === HOOK_NAME) {
              callsHook = true;
            }
          },
          'Program:exit'() {
            if (callsHook) return;
            for (const node of sensitiveImports) {
              context.report({
                node,
                messageId: 'missing',
                data: { source: String(node.source.value), hook: HOOK_NAME },
              });
            }
          },
        };
      },
    },
  },
};
