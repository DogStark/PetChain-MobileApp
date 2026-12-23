import React from 'react';
import { fireEvent, render } from '@testing-library/react-native';

import { MedicationOcrReviewModal } from '../../components/MedicationOcrReviewModal';
import { parseMedicationLabel } from '../../services/medicationLabelOcrService';

describe('MedicationOcrReviewModal', () => {
  it('renders parsed OCR fields and highlights low-confidence values for review', () => {
    const tesseractResponse = {
      data: {
        text: 'Amoxicillin 250mg twice daily',
        confidence: 72,
        words: [
          { text: 'Amoxicillin', confidence: 92 },
          { text: '250mg', confidence: 65 },
          { text: 'twice', confidence: 70 },
          { text: 'daily', confidence: 71 },
        ],
      },
    };

    const fields = parseMedicationLabel(tesseractResponse);

    const onSave = jest.fn();
    const onCancel = jest.fn();

    const { getByText, getByDisplayValue, getByTestId } = render(
      <MedicationOcrReviewModal visible={true} fields={fields} onSave={onSave} onCancel={onCancel} />,
    );

    expect(getByText('Review scanned label')).toBeTruthy();
    expect(getByDisplayValue('Amoxicillin')).toBeTruthy();
    expect(getByDisplayValue('250mg')).toBeTruthy();
    expect(getByDisplayValue('twice daily')).toBeTruthy();

    // Low-confidence fields (< 80%) are highlighted amber and labeled for review.
    expect(getByText(/Low confidence \(65%\) - please review/)).toBeTruthy();
    expect(getByTestId('ocr-dosage-input').props.style).toEqual(
      expect.arrayContaining([expect.objectContaining({ borderColor: '#f59e0b' })]),
    );

    fireEvent.press(getByText('Cancel'));
    expect(onCancel).toHaveBeenCalledTimes(1);

    fireEvent.changeText(getByTestId('ocr-name-input'), 'Amoxicillin XR');
    fireEvent.press(getByText('Save'));
    expect(onSave).toHaveBeenCalledWith({
      name: 'Amoxicillin XR',
      dosage: '250mg',
      frequency: 'twice daily',
    });
  });
});
