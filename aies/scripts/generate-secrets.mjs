#!/usr/bin/env node
import crypto from 'node:crypto';

console.log('# Generated Production Secrets for Railway Service Variables');
console.log(`JWT_ACCESS_SECRET=${crypto.randomBytes(48).toString('base64url')}`);
console.log(`JWT_REFRESH_SECRET=${crypto.randomBytes(48).toString('base64url')}`);
console.log(`APP_ENCRYPTION_KEY=${crypto.randomBytes(32).toString('hex')}`);
console.log(`OAUTH_ALEXA_CLIENT_SECRET=${crypto.randomBytes(36).toString('base64url')}`);
