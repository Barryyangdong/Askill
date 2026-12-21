import { useRef, useState } from "react";
import {
  ArrowLeft, ArrowRight, CalendarDays, ChevronDown, ChevronRight, ChevronUp, FileSpreadsheet,
  FolderOpen, MousePointer2, PanelsTopLeft, Save, Upload,
} from "lucide-react";
import { Button } from "./ui/Button";
import "./thsExportGuide.css";

const steps = [
  { name: "交割单", instruction: <>在同花顺电脑端登录交易账户，展开左侧的<b>查询</b>，点<b>交割单</b>或<b>历史成交</b>。请选成交明细，避开委托和汇总表。</> },
  { name: "选日期", instruction: <>选好<b>起始日期</b>和<b>结束日期</b>，点<b>查询</b>或<b>确定</b>。如果一次查不完，按不重叠的日期分段导出。</> },
  { name: "导出", instruction: <>在成交列表上<b>点鼠标右键</b>。有「保存」就按提示保存，否则选「输出」→「输出到 Excel 表格」。找不到时，可改用开户券商的交易软件。</> },
  { name: "拖入", instruction: <>在电脑上选中同一账户的文件，<b>按住鼠标左键</b>拖到本页下方的虚线框里再松开。也可以点虚线框选文件。核对预览后再确认导入。</> },
] as const;

const pointer = <MousePointer2 className="ths-pointer" size={23} strokeWidth={1.6} />;

/** 用占位线表示成交。示意图不显示实际账户数据。 */
function Trades() {
  return (
    <div className="ths-grid">
      {["成交日期", "证券代码", "成交数量"].map(label => (
        <div key={label}><span>{label}</span><i /><i /><i /></div>
      ))}
    </div>
  );
}

function Diagram({ step }: { step: number }) {
  if (step === 0) return (
    <>
      <div className="ths-nav">
        <span><ChevronDown size={13} />查询</span>
        <strong>交割单{pointer}</strong>
        <span>历史成交</span>
      </div>
      <Trades />
    </>
  );
  if (step === 1) return (
    <div className="flex-1">
      <div className="ths-dates">
        <span><CalendarDays size={13} />01-01</span>至<span><CalendarDays size={13} />03-31</span>
        <strong>查询{pointer}</strong>
      </div>
      <Trades />
    </div>
  );
  if (step === 2) return (
    <>
      <Trades />
      <div className="ths-menu">
        <span>右键{pointer}</span>
        <div>
          <span><Save size={13} />保存</span>
          <span>输出<ChevronRight size={13} /></span>
        </div>
        <strong>输出到 Excel 表格</strong>
      </div>
    </>
  );
  return (
    <div className="ths-drag">
      <div><FileSpreadsheet size={30} strokeWidth={1.5} />交割单.xlsx</div>
      <div className="ths-drag-path"><i /><FileSpreadsheet size={22} />{pointer}</div>
      <div><Upload size={25} strokeWidth={1.6} />下方虚线框</div>
    </div>
  );
}

export function ThsExportStep({ step }: { step: number }) {
  return (
    <>
      <p aria-live="polite" aria-atomic="true" className="ths-tip">{steps[step]!.instruction}</p>
      <div className="ths-window" aria-hidden="true">
        <div className="ths-titlebar">
          {step === 3 ? <><FolderOpen size={14} />电脑文件夹</> : <><PanelsTopLeft size={14} />网上股票交易系统</>}
          <span>操作示意</span>
        </div>
        <div className="ths-illustration"><Diagram step={step} /></div>
      </div>
    </>
  );
}

export function ThsExportGuide({ onFiles }: { onFiles: (files: File[]) => void }) {
  const [step, setStep] = useState(0);
  const details = useRef<HTMLDetailsElement>(null);
  const [dragging, setDragging] = useState(false);
  const finish = () => {
    if (!details.current) return;
    details.current.open = false;
    details.current.querySelector("summary")?.focus();
  };
  return (
    <details className="ths-guide" ref={details} onToggle={e => { if (!e.currentTarget.open) setStep(0); }}
      // 有人会把文件直接拖到图里的虚线框。和下方真实入口共用检查，避免浏览器直接打开成交单。
      data-dragging={dragging || undefined}
      onDragOver={e => { e.preventDefault(); if (e.dataTransfer.types.includes("Files")) setDragging(true); }}
      onDragLeave={e => { if (!(e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget))) setDragging(false); }}
      onDrop={e => { e.preventDefault(); setDragging(false); if (e.dataTransfer.files.length) onFiles(Array.from(e.dataTransfer.files)); }}
    >
      <summary>
        <PanelsTopLeft size={16} aria-hidden="true" />
        <strong>同花顺怎么导出成交单？</strong>
        <span>电脑端图解</span>
        <ChevronDown size={16} aria-hidden="true" />
      </summary>
      <div className="ths-guide-body">
        <ol aria-label="同花顺导出步骤">
          {steps.map(({ name }, index) => (
            <li key={name}><button type="button" aria-current={index === step ? "step" : undefined} onClick={() => setStep(index)}>
              <span aria-hidden="true">{index + 1}</span>{name}
            </button></li>
          ))}
        </ol>
        <ThsExportStep step={step} />
        <div className="mt-2 flex justify-between">
          <Button variant="ghost" size="sm" disabled={!step} onClick={() => setStep(step - 1)} icon={<ArrowLeft />}>上一步</Button>
          {step === steps.length - 1
            ? <Button size="sm" onClick={finish}>收起图解<ChevronUp /></Button>
            : <Button size="sm" onClick={() => setStep(step + 1)}>下一步<ArrowRight /></Button>}
        </div>
      </div>
    </details>
  );
}
