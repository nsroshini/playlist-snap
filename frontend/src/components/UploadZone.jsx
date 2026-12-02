import { useCallback } from 'react';
import { useDropzone } from 'react-dropzone';

function UploadZone({ onFileSelected, disabled }) {
  const onDrop = useCallback(
    (acceptedFiles, rejectedFiles) => {
      if (rejectedFiles.length > 0) {
        onFileSelected(null, 'Only PNG and JPEG images up to 20MB are supported.');
        return;
      }
      if (acceptedFiles.length > 0) {
        onFileSelected(acceptedFiles[0], null);
      }
    },
    [onFileSelected]
  );

  const { getRootProps, getInputProps, isDragActive } = useDropzone({
    onDrop,
    disabled,
    multiple: false,
    maxSize: 20 * 1024 * 1024,
    accept: {
      'image/png': ['.png'],
      'image/jpeg': ['.jpg', '.jpeg'],
    },
  });

  return (
    <div
      {...getRootProps()}
      className={`group cursor-pointer rounded-2xl border-2 border-dashed px-6 py-14 text-center transition-all duration-200
        ${isDragActive ? 'border-violet bg-violet/5' : 'border-border bg-surface/60 hover:border-violet/50 hover:bg-surface'}
        ${disabled ? 'pointer-events-none opacity-60' : ''}`}
    >
      <input {...getInputProps()} aria-label="Upload a screenshot" />

      <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-xl bg-violet/15">
        <svg width="22" height="22" viewBox="0 0 24 24" fill="none">
          <path
            d="M12 16V4m0 0L7 9m5-5 5 5M5 17v2a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-2"
            stroke="#8B7CF0"
            strokeWidth="1.8"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      </div>

      <p className="mt-4 font-display text-base font-medium text-ink">
        {isDragActive ? 'Drop it right here' : 'Drag a screenshot here'}
      </p>
      <p className="mt-1 font-body text-sm text-muted">
        or <span className="text-violet-soft underline underline-offset-2">browse your files</span>
      </p>
      <p className="mt-4 font-mono text-[11px] text-muted">PNG · JPG · JPEG — up to 20MB</p>
    </div>
  );
}

export default UploadZone;
