export default function HomePage() {
  return (
    <main className="flex min-h-screen flex-col items-center justify-center p-8 text-center">
      <h1 className="text-3xl font-bold tracking-tight">Clipper</h1>
      <p className="mt-2 text-sm text-neutral-500">
        Phase 3 Ingest API active at <code>POST /api/projects/ingest</code>. UI
        design (Phase 2) pending integration.
      </p>
    </main>
  );
}
