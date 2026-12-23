import React from 'react';
import { create } from 'react-test-renderer';

jest.mock('react-native-webview', () => ({ WebView: 'WebView' }));
jest.mock('../OptimizedImage', () => ({ OptimizedImage: 'OptimizedImage' }));

import IsolatedAttachmentPreview, {
  buildSandboxedWebViewProps,
  isNavigationAllowed,
} from '../IsolatedAttachmentPreview';

describe('IsolatedAttachmentPreview', () => {
  it('renders PDFs in a WebView with javascript disabled', () => {
    const tree = create(<IsolatedAttachmentPreview uri="https://x/a.pdf" mimeType="application/pdf" />);
    const web = tree.root.findByProps({ testID: 'isolated-pdf-preview' });
    expect(web.props.javaScriptEnabled).toBe(false);
    expect(web.props.allowFileAccess).toBe(false);
  });

  it('blocks navigation triggered by a crafted attachment', () => {
    const props = buildSandboxedWebViewProps('https://x/a.pdf');
    expect(props.onShouldStartLoadWithRequest({ url: 'https://evil.example/' })).toBe(false);
    expect(props.onShouldStartLoadWithRequest({ url: 'javascript:alert(1)' })).toBe(false);
    expect(isNavigationAllowed('https://x/a.pdf', 'https://x/a.pdf')).toBe(true);
  });

  it('renders images through OptimizedImage and never a WebView', () => {
    const tree = create(<IsolatedAttachmentPreview uri="https://x/a.png" mimeType="image/png" />);
    expect(tree.root.findAllByType('OptimizedImage' as never)).toHaveLength(1);
    expect(tree.root.findAllByType('WebView' as never)).toHaveLength(0);
  });

  it('shows AttachmentReviewState and no preview for unsupported types', () => {
    const tree = create(
      <IsolatedAttachmentPreview uri="x" mimeType="text/html" reviewStatus="accepted" />,
    );
    expect(tree.root.findAllByType('WebView' as never)).toHaveLength(0);
    expect(JSON.stringify(tree.toJSON())).toContain('Review status: Accepted');
  });
});
