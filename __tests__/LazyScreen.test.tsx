import React from 'react';
import { render } from '@testing-library/react-native';
import LazyScreen from '../src/components/LazyScreen';

describe('LazyScreen skeleton fallbacks', () => {
  it('renders the PetList skeleton layout', () => {
    const { toJSON } = render(
      <LazyScreen screen="PetList">
        <></>
      </LazyScreen>,
    );
    expect(toJSON()).toMatchSnapshot();
  });

  it('renders the Appointments skeleton layout', () => {
    const { toJSON } = render(
      <LazyScreen screen="Appointments">
        <></>
      </LazyScreen>,
    );
    expect(toJSON()).toMatchSnapshot();
  });

  it('renders the Medications skeleton layout', () => {
    const { toJSON } = render(
      <LazyScreen screen="Medications">
        <></>
      </LazyScreen>,
    );
    expect(toJSON()).toMatchSnapshot();
  });

  it('renders the HealthAlerts skeleton layout', () => {
    const { toJSON } = render(
      <LazyScreen screen="HealthAlerts">
        <></>
      </LazyScreen>,
    );
    expect(toJSON()).toMatchSnapshot();
  });
});
