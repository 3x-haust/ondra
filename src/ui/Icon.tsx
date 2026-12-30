import type { Component } from "solid-js";
import { Dynamic } from "solid-js/web";
import {
  AlertTriangle, ArrowRight, ArrowUp, BookOpen, Brain, Check, ChevronDown, ChevronRight, Circle, Clock,
  CornerDownRight, Download, ExternalLink, FileDiff, FilePen, FilePlus, FileText, FlaskConical, Folder,
  GitBranch, GitPullRequest, Globe, History, Home, Inbox, Package, KeyRound, LayoutList, Link, MessageSquare,
  Monitor, MoreHorizontal, PanelLeft, PawPrint,
  PanelRight, Pause, Play, Plus, RefreshCw, Route, Search, Settings, Shield,
  Smartphone, Sparkles, Square, SquarePen, SquareTerminal, ArrowLeft, CircleCheck, Terminal, Trash2, Video, Wrench, X, Zap, Puzzle, Bookmark,
  GitMerge, Paperclip, FolderOpen, Copy, Pencil, Lock, LockOpen, Pin, Archive, ArrowUpFromLine, GitCommitHorizontal, Minimize2, Bell, CopyPlus, Slash, AtSign, Columns3, Workflow, Repeat, Grip, SmilePlus, Palette, Minus, Maximize, LayoutGrid, Binary, CircleDot,
  Flag, Undo2, Hand, CircleArrowUp, FolderPlus, Keyboard, Languages, SunMoon, Columns2, Rows2, Maximize2, Equal, ChevronUp, WrapText,
  ArrowDown, ChevronsDownUp, FileInput, FoldVertical, Image as ImageIcon, List, ListTree, TextQuote, Eye, EyeOff, Unplug, Mic, RotateCw,
  TrendingUp, TrendingDown, Gauge, UserRound, ArrowLeftRight,
  MonitorUp, Users, Infinity as InfinityIcon, ListFilter, ArrowDownUp, GitPullRequestDraft, GitPullRequestClosed, CircleX, CircleDashed, CircleSlash, UserCheck, UserRoundX, Tag, Hammer, Camera, Power,
} from "lucide-solid";

const map: Record<string, Component<any>> = {
  share: MonitorUp, users: Users, infinity: InfinityIcon, filter: ListFilter, sort: ArrowDownUp, prDraft: GitPullRequestDraft, prClosed: GitPullRequestClosed, circleX: CircleX, circleDot: CircleDot, circleDashed: CircleDashed, circleSlash: CircleSlash,
  userOk: UserCheck, userNo: UserRoundX, tag: Tag, hammer: Hammer,
  quote: TextQuote,
  user: UserRound,
  alert: AlertTriangle, arrow: ArrowRight, send: ArrowUp, read: BookOpen, brain: Brain, check: Check,
  down: ChevronDown, chevron: ChevronRight, dot: Circle, clock: Clock, handoff: CornerDownRight,
  download: Download, external: ExternalLink, diff: FileDiff, edit: FilePen, write: FilePlus, file: FileText,
  test: FlaskConical, folder: Folder, folderOpen: FolderOpen, branch: GitBranch, pr: GitPullRequest, globe: Globe, history: History,
  home: Home, inbox: Inbox, box: Package, key: KeyRound, list: LayoutList, link: Link, board: Columns3, canvas: Workflow, repeat: Repeat, dots: Grip, minus: Minus, fit: Maximize, tidy: LayoutGrid, message: MessageSquare,
  monitor: Monitor, more: MoreHorizontal, panel: PanelRight, panelLeft: PanelLeft, pause: Pause, play: Play, plus: Plus,
  refresh: RefreshCw, route: Route, search: Search, gear: Settings, shield: Shield, phone: Smartphone,
  spark: Sparkles, stop: Square, terminal: SquareTerminal, shell: Terminal, trash: Trash2, video: Video, pet: PawPrint,
  tools: Wrench, x: X, bolt: Zap, skill: Puzzle, memory: Bookmark, compose: SquarePen, back: ArrowLeft,
  done: CircleCheck, merge: GitMerge, clip: Paperclip, open: FolderOpen, copy: Copy, pencil: Pencil, lock: Lock, unlock: LockOpen,
  pin: Pin, archive: Archive, push: ArrowUpFromLine, commit: GitCommitHorizontal, compact: Minimize2, bell: Bell, duplicate: CopyPlus, slash: Slash, at: AtSign, binary: Binary, issue: CircleDot,
  flag: Flag, undo: Undo2, hand: Hand, update: CircleArrowUp, folderPlus: FolderPlus, eye: Eye, eyeOff: EyeOff, unplug: Unplug,
  keyboard: Keyboard, language: Languages, theme: SunMoon, smilePlus: SmilePlus, palette: Palette,
  splitRight: Columns2, splitDown: Rows2, zoom: Maximize2, equal: Equal, up: ChevronUp, wrap: WrapText,
  arrowUp: ArrowUp, arrowDown: ArrowDown, goto: FileInput, listTree: ListTree, listFlat: List, collapseAll: ChevronsDownUp, fold: FoldVertical, image: ImageIcon,
  mic: Mic, rotate: RotateCw, trendUp: TrendingUp, trendDown: TrendingDown, gauge: Gauge, swap: ArrowLeftRight, camera: Camera, off: Power,
};

export function Icon(props: { name: string; size?: number; class?: string; stroke?: number; fill?: boolean }) {
  return (
    <Dynamic
      component={map[props.name] ?? Circle}
      size={props.size ?? 16}
      stroke-width={props.stroke ?? 1.5}
      fill={props.fill ? "currentColor" : "none"}
      absoluteStrokeWidth={props.stroke === undefined}
      class={`icon ${props.class ?? ""}`}
      aria-hidden="true"
    />
  );
}
