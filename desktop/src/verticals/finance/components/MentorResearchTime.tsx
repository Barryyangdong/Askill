import { useEffect, useId, useRef, useState } from 'react';
import { CalendarDays, ChevronDown, RefreshCw } from 'lucide-react';
import { isImeComposing } from '../../../core/lib/hotkeys';

const beijingTimestamp = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
});
function shortDate(date: string) {
  const parts = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!parts) return date;
  const year = beijingTimestamp.formatToParts(new Date()).find(part => part.type === 'year')?.value;
  return (parts[1] === year ? '' : parts[1] + '年') + Number(parts[2]) + '月' + Number(parts[3]) + '日';
}

interface ResearchTimeProps {
  date: string;
  following: boolean;
  onDate: (date: string) => void;
  onLatest: () => void;
  onRefresh: () => void;
  busy?: boolean;
  dateLabel?: string;
}

export function MentorResearchTime({
  date, following, onDate, onLatest, onRefresh, busy, dateLabel = '观点交易日',
}: ResearchTimeProps) {
  const [open, setOpen] = useState(false);
  const picker = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const panelId = useId();
  function dismiss() {
    setOpen(false);
    trigger.current?.focus();
  }
  useEffect(() => {
    if (!open) return;
    function outside(event: Event) {
      if (event.target instanceof Node && !picker.current?.contains(event.target)) setOpen(false);
    }
    function onEscape(event: KeyboardEvent) {
      if (!isImeComposing(event) && event.key === 'Escape') { event.preventDefault(); dismiss(); }
    }
    document.addEventListener('pointerdown', outside);
    document.addEventListener('focusin', outside);
    document.addEventListener('keydown', onEscape);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('focusin', outside);
      document.removeEventListener('keydown', onEscape);
    };
  }, [open]);

  return <div className="mentor-time">
    <div className="mentor-time-row">
      <div className="mentor-time-picker" ref={picker}>
        <button ref={trigger} type="button" className="mentor-button mentor-time-trigger" aria-expanded={open}
          aria-controls={open ? panelId : undefined} onClick={() => setOpen(value => !value)}>
          <CalendarDays size={14} aria-hidden="true"/>{date ? shortDate(date) : '选择交易日'}<ChevronDown size={13} aria-hidden="true"/>
        </button>
        {open && <div id={panelId} className="mentor-time-popover">
          <label>交易日<input aria-label={dateLabel} type="date" value={date} onChange={event => onDate(event.target.value)}/></label>
          <button className="mentor-button" type="button" disabled={busy} onClick={() => {dismiss(); onRefresh();}}>
            <RefreshCw size={14} aria-hidden="true"/>刷新当前数据
          </button>
        </div>}
      </div>
      {following ? <span className="mentor-time-follow">最近收盘日</span>
        : <button type="button" className="mentor-time-follow" onClick={onLatest}>回到最新</button>}
    </div>
  </div>;
}
