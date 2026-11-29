// PR 3D-4 owns this file and replaces this placeholder with the 3D Creator screen. The nav item stays hidden while
// STUDIO3D_READY is false, so she never sees this.
export function Studio3dScreen(_props: { initialPrompt?: string }) {
  return (
    <section aria-labelledby="studio3d-title" className="space-y-2">
      <h1 id="studio3d-title" className="text-2xl font-semibold">
        Make furniture
      </h1>
      <p>This part of Sims Helper is not ready yet.</p>
    </section>
  )
}
