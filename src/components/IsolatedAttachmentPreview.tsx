import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { WebView } from 'react-native-webview';

import AttachmentReviewState, { type AttachmentReviewDisplayStatus } from './AttachmentReviewState';
import { OptimizedImage } from './OptimizedImage';

interface Props {
  uri: string;
  mimeType: string;
  reviewStatus?: AttachmentReviewDisplayStatus;
}

/** Only the document's own source may load; any other navigation is refused. */
export function isNavigationAllowed(requestUrl: string, sourceUri: string): boolean {
  return requestUrl === sourceUri;
}

/** Props that lock a WebView down so untrusted PDF content cannot run scripts or navigate. */
export function buildSandboxedWebViewProps(sourceUri: string) {
  return {
    source: { uri: sourceUri },
    javaScriptEnabled: false,
    domStorageEnabled: false,
    allowFileAccess: false,
    allowUniversalAccessFromFileURLs: false,
    allowsLinkPreview: false,
    setSupportMultipleWindows: false,
    originWhitelist: [] as string[],
    onShouldStartLoadWithRequest: (req: { url: string }) =>
      isNavigationAllowed(req.url, sourceUri),
  };
}

/**
 * Previews an untrusted attachment in isolation: PDFs in a sandboxed WebView
 * (javascript disabled, navigation blocked), images via OptimizedImage only.
 * Other types are not previewed at all.
 */
export default function IsolatedAttachmentPreview({ uri, mimeType, reviewStatus }: Props) {
  const type = mimeType.toLowerCase();
  let body: React.ReactNode;
  if (type === 'application/pdf') {
    body = (
      <WebView
        {...buildSandboxedWebViewProps(uri)}
        style={styles.preview}
        testID="isolated-pdf-preview"
      />
    );
  } else if (type.startsWith('image/')) {
    body = <OptimizedImage uri={uri} style={styles.preview} testID="isolated-image-preview" />;
  } else {
    body = <Text style={styles.note}>Preview is not available for this file type.</Text>;
  }
  return (
    <View>
      {body}
      <AttachmentReviewState status={reviewStatus} />
    </View>
  );
}

const styles = StyleSheet.create({
  preview: { width: '100%', height: 320, backgroundColor: '#f8fafc' },
  note: { color: '#4b5563', fontSize: 12, padding: 8 },
});
