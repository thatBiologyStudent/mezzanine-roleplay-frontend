import { useState } from 'react';
import { Plus, Trash2, X } from 'lucide-react';
import { db, saveMediaBlob } from '../../db';
import { pickFile } from '../../services/platform/files';
import type { AppSettings, UserPersona } from '../../types';
import { AvatarImage } from '../ui/AvatarImage';
import { FileDropTarget } from '../ui/FileDropTarget';
import { useToast } from '../ui/ToastProvider';
import { PersonaAssistField } from './PersonaAssistField';
import type { AddonSlotHelper } from '../../services/addons/slots';

interface PersonasModalProps {
  settings: AppSettings;
  personas: UserPersona[];
  onClose: () => void;
  addonHelper?: AddonSlotHelper;
}

/** Who you play: create personas, set the default, edit bios and avatars. Changes save right away. */
export function PersonasModal({ settings, personas, onClose, addonHelper }: PersonasModalProps) {
  const { notify, confirm } = useToast();
  const [newPersonaName, setNewPersonaName] = useState('');
  const [newPersonaBio, setNewPersonaBio] = useState('');

  const handleCreatePersona = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newPersonaName.trim()) return;
    const persona: UserPersona = {
      id: `persona-${crypto.randomUUID().slice(0, 8)}`,
      name: newPersonaName.trim(),
      bio: newPersonaBio.trim(),
      created_at: Date.now(),
    };
    await db.personas.put(persona);
    setNewPersonaName('');
    setNewPersonaBio('');
    notify({ type: 'success', title: `Persona "${persona.name}" created` });
  };

  const handleUploadPersonaAvatar = async (persona: UserPersona, dropped?: File) => {
    const file = dropped ?? (await pickFile('image/*'));
    if (!file) return;
    const blobId = await saveMediaBlob(file);
    await db.personas.update(persona.id, { avatar_blob_id: blobId });
    notify({ type: 'success', title: 'Persona avatar updated' });
  };

  const handleDeletePersona = async (persona: UserPersona) => {
    if (personas.length <= 1) {
      notify({ type: 'warning', title: 'At least one persona is required' });
      return;
    }
    const ok = await confirm({
      title: `Delete persona "${persona.name}"?`,
      description: 'Existing chats using this persona will fall back to your default persona.',
      confirmLabel: 'Delete Persona',
      destructive: true,
    });
    if (!ok) return;
    await db.personas.delete(persona.id);
    if (settings.default_persona_id === persona.id) {
      const nextDefault = personas.find((p) => p.id !== persona.id)?.id ?? '';
      await db.settings.put({ ...settings, default_persona_id: nextDefault });
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="personas-modal-title"
      className="modal-safe fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-3 sm:p-6 backdrop-blur-xs"
    >
      <div className="flex max-h-[min(90vh,100%)] w-full max-w-3xl flex-col overflow-hidden rounded-xl border border-[#282832] bg-[#121216] shadow-2xl">
        <div className="flex items-center justify-between border-b border-[#23232B] px-5 py-4">
          <div>
            <h2 id="personas-modal-title" className="font-display text-lg font-semibold text-[#ECEAE4]">
              Personas
            </h2>
            <p className="text-xs text-[#9C988D]">Who you play. Pick one per chat in the message bar; changes save right away.</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close personas"
            className="rounded-lg p-2 text-[#9C988D] hover:bg-white/5 hover:text-[#ECEAE4]"
          >
            <X className="h-4.5 w-4.5" />
          </button>
        </div>
        <div className="flex-1 overflow-y-auto px-5 py-5">
        <div className="space-y-5">
          <form
            onSubmit={handleCreatePersona}
            className="space-y-3 rounded-lg border border-[#262630] bg-[#15151B] p-4"
          >
            <h3 className="text-xs font-semibold text-[#ECEAE4]">Create New User Persona</h3>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <input
                type="text"
                required
                value={newPersonaName}
                onChange={(e) => setNewPersonaName(e.target.value)}
                placeholder="Persona Name (e.g., Rowan Mercer)"
                className="rounded-lg border border-[#2A2A34] bg-[#0E0E12] px-3 py-2 text-xs text-[#ECEAE4]"
              />
              <button
                type="submit"
                className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-[#D99B3E] px-3 py-2 text-xs font-semibold text-[#0B0B0D] hover:bg-[#E5AB52]"
              >
                <Plus className="h-3.5 w-3.5" />
                Add Persona
              </button>
            </div>
            <textarea
              rows={2}
              value={newPersonaBio}
              onChange={(e) => setNewPersonaBio(e.target.value)}
              placeholder="Bio, appearance, or background injected into the prompt…"
              className="w-full rounded-lg border border-[#2A2A34] bg-[#0E0E12] p-2.5 text-xs text-[#ECEAE4]"
            />
          </form>

          <ul className="space-y-2.5">
            {personas.map((persona) => {
              const isDefault = settings.default_persona_id === persona.id;
              return (
                <li
                  key={persona.id}
                  className="flex flex-col gap-3 rounded-lg border border-[#24242E] bg-[#141419] p-3.5 sm:flex-row sm:items-start"
                >
                  <FileDropTarget
                    onFile={(f) => void handleUploadPersonaAvatar(persona, f)}
                    className="shrink-0 self-start"
                  >
                    <AvatarImage
                      blobId={persona.avatar_blob_id}
                      fallbackUrl={persona.fallback_avatar_url}
                      name={persona.name}
                      sizeClass="h-14 w-14"
                    />
                  </FileDropTarget>
                  <div className="min-w-0 flex-1 space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-display text-sm font-semibold text-[#ECEAE4]">
                        {persona.name}
                      </span>
                      <div className="flex items-center gap-2 text-xs">
                        <button
                          type="button"
                          onClick={() => handleUploadPersonaAvatar(persona)}
                          className="text-[#CFCBC0] hover:text-[#D99B3E]"
                        >
                          Upload Avatar
                        </button>
                        <span className="text-[#4A4A58]">·</span>
                        <button
                          type="button"
                          onClick={() => void db.settings.put({ ...settings, default_persona_id: persona.id })}
                          className={
                            isDefault
                              ? 'font-semibold text-[#D99B3E]'
                              : 'text-[#9C988D] hover:text-[#ECEAE4]'
                          }
                        >
                          {isDefault ? 'Default Persona' : 'Set Default'}
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDeletePersona(persona)}
                          aria-label={`Delete persona ${persona.name}`}
                          className="rounded p-1 text-[#706D64] hover:text-[#E36574]"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>
                    <PersonaAssistField
                      persona={persona}
                      field="bio"
                      rows={3}
                      settings={settings}
                      addonHelper={addonHelper}
                      placeholder="Who they are: background, personality, how they act. A rough idea is enough for AI Assist."
                      onSave={(patch) => void db.personas.update(persona.id, patch)}
                    />
                    <PersonaAssistField
                      persona={persona}
                      field="appearance"
                      settings={settings}
                      addonHelper={addonHelper}
                      placeholder="e.g. tall woman, short silver hair, scar over left brow, worn leather coat"
                      onSave={(patch) => void db.personas.update(persona.id, patch)}
                    />
                  </div>
                </li>
              );
            })}
          </ul>
        </div>
        </div>
      </div>
    </div>
  );
}
