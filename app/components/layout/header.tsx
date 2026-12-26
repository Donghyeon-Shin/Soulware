import { Minus, X } from 'lucide-react';
import { Button } from '~/components/ui/button';
import ApprovalSettings from './approvalSettings';

export default function Header() {
  return (
    <header className='flex justify-between border-b border-border pr-2 pl-4 [-webkit-app-region:drag]'>
      <div className='flex items-center gap-2'>
        <svg className='size-6.5 stroke-primary stroke-3' viewBox='0 0 28 28' aria-hidden='true'>
          <path d='M3 13v5m5.5-9v13M14 4v20m5.5-18v13M25 10v5' />
        </svg>
        <p className='text-lg font-semibold tracking-[-0.6px]'>Soulware</p>
      </div>
      <div className='flex items-center'>
        <ApprovalSettings />
        <Button
          id='minimize'
          variant='ghost'
          size='icon-sm'
          className='w-10.5 rounded-md'
          aria-label='최소화'
          disabled={!window.windowControls}
          onClick={window.windowControls?.minimize}
        >
          <Minus className='size-4.5' />
        </Button>
        <Button
          id='close'
          variant='ghost'
          size='icon-sm'
          className='w-10.5 rounded-md hover:bg-destructive/15 hover:text-destructive'
          aria-label='닫기'
          disabled={!window.windowControls}
          onClick={window.windowControls?.close}
        >
          <X className='size-4.5' />
        </Button>
      </div>
    </header>
  );
}
