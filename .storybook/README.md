# Storybook

Component stories for the PetChain mobile app, rendered on-device with
`@storybook/react-native` 8.6 (CSF3 format).

## Running Storybook

`App.tsx` renders the Storybook UI instead of the app when `STORYBOOK_ENABLED=true`.
Set it inline (it is not in `.env.example`), then start Expo:

```bash
STORYBOOK_ENABLED=true npm start
```

Unset the variable to get the normal app back.

To regenerate the story index after adding or removing story files:

```bash
npm run storybook:ci
```

## How stories are discovered

- `main.js` globs `../src/components/**/*.stories.@(ts|tsx|js|jsx|mdx)`.
- `storybook.requires.js` imports every story file so the on-device runtime
  registers them. It is the index the runtime loads.
- `npm run storybook:ci` (`sb-rn-get-stories`) regenerates the index from the
  stories on disk. Run it after adding or removing a story file and commit the
  result.

## Adding a story

1. Create `src/components/<Name>.stories.tsx` next to the component.
2. Export a `meta` object typed as `Meta<typeof Component>` with the title
   `Components/<Name>`:

   ```tsx
   import type { Meta, StoryObj } from '@storybook/react';
   import { action } from '@storybook/addon-actions';

   import { MyComponent } from './MyComponent';

   const meta: Meta<typeof MyComponent> = {
     title: 'Components/MyComponent',
     component: MyComponent,
   };
   export default meta;

   type Story = StoryObj<typeof MyComponent>;

   export const Default: Story = {
     args: { onPress: action('onPress') },
   };
   ```

3. Cover the states the component actually has. Where applicable, include:
   - **Default** — the normal, populated state.
   - **Loading / disabled** — a pending state, or a `disabled` prop if it has one.
   - **Error / empty** — a failure message or a no-data state.
   - **Controlled** — for stateful components, a `render` function that owns
     the state with `useState` (see `AccessibleModal.stories.tsx`).
4. Run `npm run storybook:ci` so the new file is added to
   `storybook.requires.js`.

## Conventions

- Theme and safe-area context come from the global decorator in `preview.js`
  (`ThemeProvider`). Do not wrap stories in a second `ThemeProvider`.
- Use `action('onX')` from `@storybook/addon-actions` for callbacks so events
  appear in the Actions panel.
- Stories must render React Native primitives (`View`, `Text`,
  `TouchableOpacity`). Web-only markup (`span`, `button`) will not render on
  device; components that use it cannot have stories here.
- Keep one story per meaningful state. Give it a JSDoc line that says what it shows.

## Known gaps

Some components named in the component-library issue do not exist in `src/`
yet, so they have no stories:

- A generic `Button` (the closest existing components are `EmergencyCallButton`
  and `SOSButton`, which both have stories).
- `PetCard`, `MedicationCard`, `AppointmentCard`. Pet summary cards are rendered
  inside `PetAggregateView`, which has stories.
- `HealthMetricChart` is covered by `HealthScoreChart` and `MetricBarChart`.
- `CopyButton` renders web-only markup and cannot be shown in this runtime.
