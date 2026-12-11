import { timingSafeEqual } from 'node:crypto';

export function createBridgeAuthenticator(secret) {
    if (typeof secret !== 'string' || secret.length < 48) {
        throw new Error('COPILOT_CLI_SECRET must contain at least 48 characters.');
    }

    const expected = Buffer.from(secret, 'utf8');

    return (request) => {
        const authorization = request.headers?.authorization;
        if (typeof authorization !== 'string' || !authorization.startsWith('Bearer ')) {
            return false;
        }

        const actual = Buffer.from(authorization.slice(7), 'utf8');
        return actual.length === expected.length && timingSafeEqual(actual, expected);
    };
}

export function createBridgeAuthenticatorFromEnvironment(environment = process.env) {
    const secret = environment.COPILOT_CLI_SECRET;
    delete environment.COPILOT_CLI_SECRET;
    return createBridgeAuthenticator(secret);
}
