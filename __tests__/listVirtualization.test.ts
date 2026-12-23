import fs from 'fs';
import path from 'path';

describe('PetListScreen list virtualisation', () => {
  const screenPath = path.resolve(__dirname, '../src/screens/PetListScreen.tsx');
  const utilPath = path.resolve(__dirname, '../src/utils/listVirtualization.ts');

  const screenSource = fs.readFileSync(screenPath, 'utf8');
  const utilSource = fs.existsSync(utilPath) ? fs.readFileSync(utilPath, 'utf8') : '';

  it('uses a virtualised list component (FlashList or FlatList)', () => {
    expect(screenSource).toMatch(/FlashList|FlatList/);
  });

  it('provides getItemLayout for fixed-height rows', () => {
    expect(screenSource).toMatch(/getItemLayout/);
  });

  it('configures virtualization tuning props for large pet counts', () => {
    expect(screenSource).toMatch(/keyExtractor/);
    expect(screenSource).toMatch(/initialNumToRender|estimatedItemSize/);
  });

  it('exposes a reusable virtualization config util', () => {
    expect(utilSource).toMatch(/getItemLayout/);
    expect(utilSource).toMatch(/PET_ROW_HEIGHT|ITEM_HEIGHT/);
  });

  it('preserves the empty state and loading skeleton', () => {
    expect(screenSource).toMatch(/EmptyState|empty/i);
    expect(screenSource).toMatch(/Skeleton|loading/i);
  });
});
