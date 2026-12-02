function LoadingState({
  label = 'Reading your screenshot… this can take a little while.',
}) {
  return (
    <div className="flex flex-col items-center justify-center gap-4 py-16">
      <div className="relative h-10 w-10">
        <div className="absolute inset-0 rounded-full border-2 border-border" />
        <div className="absolute inset-0 animate-spin rounded-full border-2 border-transparent border-t-violet" />
      </div>
      <p className="font-body text-sm text-muted">{label}</p>
    </div>
  );
}

export default LoadingState;
