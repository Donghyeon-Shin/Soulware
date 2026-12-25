import { Minus, X } from 'lucide-react';
import { Button } from '~/components/ui/button';

export default function Header() {
  return (
    <header className='flex items-center border-b border-line pr-2 pl-[23px] [-webkit-app-region:drag]'>
      <svg
        className='mr-[9px] size-6.5 stroke-mint stroke-3'
        viewBox='0 0 28 28'
        aria-hidden='true'
      >
        <path d='M3 13v5m5.5-9v13M14 4v20m5.5-18v13M25 10v5' />
      </svg>
      <strong className='mr-auto text-[18px] font-semibold tracking-[-0.6px]'>Soulware</strong>
      <Button
        id='minimize'
        variant='ghost'
        size='icon-sm'
        className='w-10.5 rounded-[7px]'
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
        className='w-10.5 rounded-[7px] hover:bg-[#ad384d]'
        aria-label='닫기'
        disabled={!window.windowControls}
        onClick={window.windowControls?.close}
      >
        <X className='size-4.5' />
      </Button>
    </header>
  );
}
