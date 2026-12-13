export interface RegisterFormInput {
  displayName: string;
  email: string;
  password: string;
  confirmPassword: string;
}

export interface RegisterFieldErrors {
  displayName?: string;
  email?: string;
  password?: string;
  confirmPassword?: string;
}

export interface PasswordRuleCheck {
  id: string;
  label: string;
  met: boolean;
}

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

export function evaluatePasswordRules(password: string): PasswordRuleCheck[] {
  return [
    { id: 'length', label: 'At least 10 characters (max 128)', met: password.length >= 10 && password.length <= 128 },
    { id: 'upper', label: 'At least one uppercase letter (A-Z)', met: /[A-Z]/.test(password) },
    { id: 'lower', label: 'At least one lowercase letter (a-z)', met: /[a-z]/.test(password) },
    { id: 'digit', label: 'At least one number (0-9)', met: /[0-9]/.test(password) },
  ];
}

export function validateEmail(email: string): string | undefined {
  const trimmed = email.trim();
  if (!trimmed) return 'Email address is required.';
  if (trimmed.length > 255 || !EMAIL_PATTERN.test(trimmed)) {
    return 'Enter a valid email address.';
  }
  return undefined;
}

export function validateRegisterInput(input: RegisterFormInput): RegisterFieldErrors {
  const errors: RegisterFieldErrors = {};

  const displayName = input.displayName.trim();
  if (displayName.length < 2) {
    errors.displayName = 'Display name must be at least 2 characters.';
  } else if (displayName.length > 120) {
    errors.displayName = 'Display name must be 120 characters or fewer.';
  }

  const emailErr = validateEmail(input.email);
  if (emailErr) {
    errors.email = emailErr;
  }

  if (input.password.length < 10) {
    errors.password = 'Password must be at least 10 characters.';
  } else if (input.password.length > 128) {
    errors.password = 'Password exceeds maximum length of 128 characters.';
  } else if (!/[A-Z]/.test(input.password)) {
    errors.password = 'Password must contain at least one uppercase letter.';
  } else if (!/[a-z]/.test(input.password)) {
    errors.password = 'Password must contain at least one lowercase letter.';
  } else if (!/[0-9]/.test(input.password)) {
    errors.password = 'Password must contain at least one number.';
  }

  if (input.confirmPassword !== input.password) {
    errors.confirmPassword = 'Passwords do not match.';
  }

  return errors;
}

export function validateLoginInput(input: { email: string; password: string }): {
  email?: string;
  password?: string;
} {
  const errors: { email?: string; password?: string } = {};
  const emailErr = validateEmail(input.email);
  if (emailErr) errors.email = emailErr;
  if (!input.password) errors.password = 'Password is required.';
  else if (input.password.length > 128) errors.password = 'Password exceeds maximum length.';
  return errors;
}
