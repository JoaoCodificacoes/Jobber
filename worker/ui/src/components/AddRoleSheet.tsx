import React, { useState } from "react";
import { useJobberStore } from "../hooks/useJobberStore";

export const AddRoleSheet: React.FC = () => {
  const { state, closeSheet, addManualRole } = useJobberStore();
  const [company, setCompany] = useState("");
  const [title, setTitle] = useState("");
  const [city, setCity] = useState("Remote EU");
  const [stageId, setStageId] = useState(state.stages[0]?.id ?? "interested");
  const [base, setBase] = useState("");
  const [url, setUrl] = useState("");

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!company.trim() || !title.trim()) return;
    addManualRole({
      company,
      title,
      city,
      stageId,
      base: Number(base) || 0,
      url,
    });
  };

  return (
    <>
      <div className="flex-1 overflow-y-auto p-5 sm:p-6 space-y-5">
        <div className="flex items-center justify-between">
          <h2 className="text-lg font-semibold tracking-[-0.02em] text-[#0B0B0C]">
            Add Role
          </h2>
          <button
            type="button"
            aria-label="Close panel"
            onClick={closeSheet}
            className="press w-8 h-8 rounded-full bg-[#F2F2F4] flex items-center justify-center text-base text-[#5C5C66]"
          >
            &times;
          </button>
        </div>

        <form id="add-role-form" onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label className="text-xs font-medium text-[#6A6A74] block mb-1">
              Company
            </label>
            <input
              required
              autoFocus
              type="text"
              value={company}
              onChange={(e) => setCompany(e.target.value)}
              placeholder="e.g. Hetzner"
              className="w-full bg-[#F4F4F6] focus:bg-white border border-transparent focus:border-[#0B0B0C] rounded-xl px-3.5 py-2.5 text-sm outline-none"
            />
          </div>

          <div>
            <label className="text-xs font-medium text-[#6A6A74] block mb-1">
              Role Title
            </label>
            <input
              required
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="e.g. Infrastructure Software Engineer"
              className="w-full bg-[#F4F4F6] focus:bg-white border border-transparent focus:border-[#0B0B0C] rounded-xl px-3.5 py-2.5 text-sm outline-none"
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="text-xs font-medium text-[#6A6A74] block mb-1">
                City / Remote
              </label>
              <input
                type="text"
                value={city}
                onChange={(e) => setCity(e.target.value)}
                className="w-full bg-[#F4F4F6] focus:bg-white border border-transparent focus:border-[#0B0B0C] rounded-xl px-3.5 py-2.5 text-sm outline-none"
              />
            </div>

            <div>
              <label className="text-xs font-medium text-[#6A6A74] block mb-1">
                Stage
              </label>
              <select
                value={stageId}
                onChange={(e) => setStageId(e.target.value)}
                className="w-full bg-[#F4F4F6] rounded-xl px-3.5 py-2.5 text-sm outline-none"
              >
                {state.stages.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div>
            <label className="text-xs font-medium text-[#6A6A74] block mb-1">
              Est. Base (k/yr)
            </label>
            <input
              type="number"
              min={0}
              value={base}
              onChange={(e) => setBase(e.target.value)}
              placeholder="95"
              className="mono w-full bg-[#F4F4F6] focus:bg-white border border-transparent focus:border-[#0B0B0C] rounded-xl px-3.5 py-2.5 text-sm outline-none"
            />
          </div>

          <div>
            <label className="text-xs font-medium text-[#6A6A74] block mb-1">
              Job Link (optional)
            </label>
            <input
              type="url"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder="https://company.com/careers/..."
              className="mono w-full bg-[#F4F4F6] focus:bg-white border border-transparent focus:border-[#0B0B0C] rounded-xl px-3.5 py-2 text-xs outline-none"
            />
          </div>
        </form>
      </div>

      <div className="shrink-0 px-5 py-3.5 border-t border-[#11111A]/[0.06] bg-[#F7F7F9]/80 flex items-center justify-between gap-2.5">
        <button
          type="button"
          onClick={closeSheet}
          className="press h-10 px-4 rounded-full bg-[#F2F2F4] text-[#5C5C66] text-xs font-semibold"
        >
          Cancel
        </button>
        <button
          type="submit"
          form="add-role-form"
          className="cobalt-btn h-10 px-5 rounded-full text-xs font-semibold"
        >
          Add to Pipeline
        </button>
      </div>
    </>
  );
};
