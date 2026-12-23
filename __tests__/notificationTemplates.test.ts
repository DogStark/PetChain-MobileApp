import {
  DEFAULT_TEMPLATES,
  SAMPLE_VALUES,
  getTemplateBody,
  renderTemplate,
  validateTemplateBody,
} from '../src/utils/notificationTemplates';

describe('notificationTemplates', () => {
  it('substitutes supported variables with sample values', () => {
    const rendered = renderTemplate(
      'Give {petName} {medicationName} before {appointmentTime} with {vetName}.',
    );
    expect(rendered).toBe(
      `Give ${SAMPLE_VALUES['{petName}']} ${SAMPLE_VALUES['{medicationName}']} before ${SAMPLE_VALUES['{appointmentTime}']} with ${SAMPLE_VALUES['{vetName}']}.`,
    );
  });

  it('validates supported variables', () => {
    expect(validateTemplateBody('Hi {petName}, time for {medicationName}.')).toBeNull();
  });

  it('rejects unsupported variables with a clear error', () => {
    const error = validateTemplateBody('Hi {petName}, see {unknownVar}.');
    expect(error).not.toBeNull();
    expect(error).toContain('{unknownVar}');
  });

  it('falls back to the default template when no custom template is set', () => {
    expect(getTemplateBody('medication', {})).toBe(DEFAULT_TEMPLATES.medication.body);
  });

  it('uses the custom template when set', () => {
    expect(getTemplateBody('appointment', { appointment: 'Custom {petName}' })).toBe(
      'Custom {petName}',
    );
  });
});
