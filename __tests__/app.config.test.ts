import {
  validateConfigValue,
  ConfigurationError,
  CONFIG_SCHEMA,
} from '../app.config';

describe('validateConfigValue', () => {
  const profile = 'test';

  describe('string type', () => {
    it('accepts a non-empty string', () => {
      expect(() =>
        validateConfigValue('API_BASE_URL', 'https://api.example.com', profile)
      ).not.toThrow();
    });

    it('throws ConfigurationError for a missing required public value', () => {
      expect(() => validateConfigValue('API_BASE_URL', undefined, profile)).toThrow(
        ConfigurationError
      );
      expect(() => validateConfigValue('API_BASE_URL', undefined, profile)).toThrow(
        /API_BASE_URL/
      );
      expect(() => validateConfigValue('API_BASE_URL', undefined, profile)).toThrow(
        new RegExp(profile)
      );
    });

    it('throws ConfigurationError for an empty required value', () => {
      expect(() => validateConfigValue('API_BASE_URL', '', profile)).toThrow(
        ConfigurationError
      );
    });
  });

  describe('secret type', () => {
    it('accepts a present secret', () => {
      expect(() =>
        validateConfigValue('API_SECRET', 'super-secret-value', profile)
      ).not.toThrow();
    });

    it('throws ConfigurationError when a required secret is absent', () => {
      expect(() => validateConfigValue('API_SECRET', undefined, profile)).toThrow(
        ConfigurationError
      );
      expect(() => validateConfigValue('API_SECRET', undefined, profile)).toThrow(
        /API_SECRET/
      );
    });

    it('never includes the secret value in the error message', () => {
      const secret = 'do-not-leak-this-secret';
      let message = '';
      try {
        validateConfigValue('API_SECRET', secret, profile, { required: false });
      } catch (err) {
        message = (err as Error).message;
      }
      expect(message).not.toContain(secret);
    });
  });

  describe('url type', () => {
    it('accepts a valid HTTPS URL', () => {
      expect(() =>
        validateConfigValue('API_BASE_URL', 'https://api.example.com/v1', profile)
      ).not.toThrow();
    });

    it('throws ConfigurationError for a non-HTTPS URL', () => {
      expect(() =>
        validateConfigValue('API_BASE_URL', 'http://api.example.com', profile)
      ).toThrow(ConfigurationError);
    });

    it('throws ConfigurationError for a malformed URL', () => {
      expect(() =>
        validateConfigValue('API_BASE_URL', 'not-a-url', profile)
      ).toThrow(ConfigurationError);
    });
  });

  describe('boolean type', () => {
    it('accepts "true" and "false"', () => {
      expect(() =>
        validateConfigValue('FEATURE_ENABLED', 'true', profile)
      ).not.toThrow();
      expect(() =>
        validateConfigValue('FEATURE_ENABLED', 'false', profile)
      ).not.toThrow();
    });

    it('throws ConfigurationError for a non-boolean value', () => {
      expect(() =>
        validateConfigValue('FEATURE_ENABLED', 'yes', profile)
      ).toThrow(ConfigurationError);
      expect(() =>
        validateConfigValue('FEATURE_ENABLED', '1', profile)
      ).toThrow(ConfigurationError);
    });
  });

  describe('CONFIG_SCHEMA coverage', () => {
    it('validates every entry in CONFIG_SCHEMA', () => {
      for (const key of Object.keys(CONFIG_SCHEMA)) {
        const entry = CONFIG_SCHEMA[key];
        const sample =
          entry.type === 'url'
            ? 'https://example.com'
            : entry.type === 'boolean'
            ? 'true'
            : 'sample-value';
        expect(() => validateConfigValue(key, sample, profile)).not.toThrow();
      }
    });
  });
});
