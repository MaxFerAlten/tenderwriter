export async function sendAndDisconnect(session, prompt, timeoutMs) {
    try {
        return await session.sendAndWait({ prompt }, timeoutMs);
    } finally {
        await session.disconnect();
    }
}
