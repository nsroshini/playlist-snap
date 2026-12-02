import { useState, useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import { scanScreenshot } from '../services/api.js';
import { useScanContext } from '../context/AppContext.jsx';

const MAX_SIZE_BYTES = 20 * 1024 * 1024;
const ACCEPTED_TYPES = ['image/png', 'image/jpeg', 'image/jpg'];

export function useUpload() {
  const [isUploading, setIsUploading] = useState(false);
  const [error, setError] = useState(null);
  const { setScanResult, setSourceFileName, setScreenshotFile } = useScanContext();
  const navigate = useNavigate();

  const validateFile = useCallback((file) => {
    if (!ACCEPTED_TYPES.includes(file.type)) {
      return 'Only PNG and JPEG images are supported.';
    }
    if (file.size > MAX_SIZE_BYTES) {
      return 'Image exceeds the 20MB limit.';
    }
    return null;
  }, []);

  const uploadFile = useCallback(
    async (file) => {
      setError(null);
      const validationError = validateFile(file);
      if (validationError) {
        setError(validationError);
        return;
      }

      setIsUploading(true);
      try {
        const result = await scanScreenshot(file);
        setScanResult(result);
        setSourceFileName(file.name);
        setScreenshotFile(file);
        navigate('/summary');
      } catch (err) {
        setError(err.message || 'Something went wrong. Please try again.');
      } finally {
        setIsUploading(false);
      }
    },
    [validateFile, setScanResult, setSourceFileName, setScreenshotFile, navigate]
  );

  return { uploadFile, isUploading, error, setError };
}
