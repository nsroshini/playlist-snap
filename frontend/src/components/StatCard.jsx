function StatCard({ label, value, accent = 'ink' }) {
  const colorClass =
    {
      ink: 'text-ink',
      teal: 'text-teal',
      coral: 'text-coral',
      violet: 'text-violet-soft',
    }[accent] || 'text-ink';

  return (
    <div className="rounded-xl border border-border bg-surface px-5 py-4">
      <p className="font-body text-xs uppercase tracking-wide text-muted">{label}</p>
      <p className={`mt-1.5 font-mono text-2xl font-medium ${colorClass}`}>{value}</p>
    </div>
  );
}

export default StatCard;
