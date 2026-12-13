import { useEffect, useRef, useState, type TextareaHTMLAttributes } from 'react';

type Props = Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, 'value' | 'onChange'> & {
  value: string;
  /** Called with the new text on every edit; it may save asynchronously. */
  onSave: (text: string) => void;
};

/**
 * A textarea for text that is saved to the database as you type. It keeps its own copy while focused, so the
 * saved value arriving a moment after each keystroke can't overwrite newer typing (which jumped the cursor to
 * the end and doubled letters). It takes the saved value again whenever you are not typing in it.
 */
export function SavedTextarea({ value, onSave, onFocus, onBlur, ...rest }: Props) {
  const [draft, setDraft] = useState(value);
  const focused = useRef(false);

  useEffect(() => {
    if (!focused.current) setDraft(value);
  }, [value]);

  return (
    <textarea
      {...rest}
      value={draft}
      onFocus={(e) => {
        focused.current = true;
        onFocus?.(e);
      }}
      onBlur={(e) => {
        focused.current = false;
        onBlur?.(e);
      }}
      onChange={(e) => {
        setDraft(e.target.value);
        onSave(e.target.value);
      }}
    />
  );
}
