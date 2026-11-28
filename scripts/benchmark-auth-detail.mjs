export async function replyToAuthenticatedDetail(route, read) {
  try {
    const id = new URL(route.request().url()).searchParams.get("id")
    const response = await read(id)
    await route.fulfill({ status: response.status(), body: await response.body(), contentType: "application/json" })
  } catch {
    // Playwright diagnostics may include authenticated request headers.
    await route.abort().catch(() => {})
  }
}
