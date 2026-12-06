import React, { useEffect, useState, useCallback, useRef } from 'react';
import { Media, MediaAlbum, MediaAsset } from '@capacitor-community/media';
import {
  X,
  ZoomIn,
  Check,
  RefreshCw,
  FolderOpen,
  Image as ImageIcon,
  List,
  ChevronDown,
  ChevronUp,
  Eye,
  EyeOff,
} from 'lucide-react';
import { getThumbnailSrc, loadAndCompressMediaAsset } from '../utils/mediaLoader';
import { useBackHandler } from '../hooks/useAndroidBackButton';

export const LAST_ALBUM_STORAGE_KEY = 'docutek_last_album_identifier';
const CACHED_ALBUMS_SESSION_KEY = 'docutek_cached_albums_v1';
const ALL_ALBUMS_ID = '__ALL__';
const PAGE_SIZE = 30;
const MAX_AUTO_SKIP_BATCHES = 3;

interface LocalGalleryModalProps {
  isOpen: boolean;
  usedMediaIdentifiers?: Set<string>;
  onSelectPhoto: (compressedDataUrl: string, sourceIdentifier?: string) => void;
  onFallbackFilePicker: () => void;
  onClose: () => void;
}

function readCachedAlbumsFromSession(): MediaAlbum[] {
  try {
    const raw = sessionStorage.getItem(CACHED_ALBUMS_SESSION_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as MediaAlbum[]) : [];
  } catch {
    return [];
  }
}

export const LocalGalleryModal: React.FC<LocalGalleryModalProps> = ({
  isOpen,
  usedMediaIdentifiers,
  onSelectPhoto,
  onFallbackFilePicker,
  onClose,
}) => {
  const [albums, setAlbums] = useState<MediaAlbum[]>(() => readCachedAlbumsFromSession());
  const [selectedAlbumId, setSelectedAlbumId] = useState<string>(() => {
    try {
      return localStorage.getItem(LAST_ALBUM_STORAGE_KEY) || ALL_ALBUMS_ID;
    } catch {
      return ALL_ALBUMS_ID;
    }
  });
  const [photos, setPhotos] = useState<MediaAsset[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [isLoadingAlbums, setIsLoadingAlbums] = useState(false);
  const [isLoadingPhotos, setIsLoadingPhotos] = useState(false);
  const [isLoadingMore, setIsLoadingMore] = useState(false);
  const [isSelectingPhoto, setIsSelectingPhoto] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [previewAsset, setPreviewAsset] = useState<MediaAsset | null>(null);
  const [showVerticalFolders, setShowVerticalFolders] = useState(false);
  const [showAlreadyPicked, setShowAlreadyPicked] = useState(false);

  const tabRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const usedIdsRef = useRef<Set<string> | undefined>(usedMediaIdentifiers);
  usedIdsRef.current = usedMediaIdentifiers;

  const sortAlbumsPriority = (rawAlbums: MediaAlbum[]): MediaAlbum[] => {
    const priorityOrder = [
      'timemark',
      'timestamp',
      'camera',
      'dcim',
      'whatsapp',
      'screenshots',
      'pictures',
      'download',
    ];
    const seen = new Set<string>();
    const unique = rawAlbums.filter((alb) => {
      if (!alb.identifier || seen.has(alb.identifier)) return false;
      seen.add(alb.identifier);
      return true;
    });

    return unique.sort((a, b) => {
      const aName = (a.name || '').toLowerCase();
      const bName = (b.name || '').toLowerCase();
      const aIdx = priorityOrder.findIndex((p) => aName.includes(p));
      const bIdx = priorityOrder.findIndex((p) => bName.includes(p));
      if (aIdx !== -1 && bIdx !== -1) return aIdx - bIdx;
      if (aIdx !== -1) return -1;
      if (bIdx !== -1) return 1;
      return aName.localeCompare(bName);
    });
  };

  const loadAlbums = useCallback(async (forceRefresh: boolean = false) => {
    // Gunakan cache sessionStorage agar daftar album langsung muncul 0 detik saat modal dibuka ulang
    const cached = readCachedAlbumsFromSession();
    if (!forceRefresh && cached.length > 0) {
      setAlbums(cached);
      return;
    }

    setIsLoadingAlbums(true);
    setErrorMessage(null);
    try {
      const res = await Media.getAlbums();
      const sorted = sortAlbumsPriority(res.albums || []);
      setAlbums(sorted);
      try {
        sessionStorage.setItem(CACHED_ALBUMS_SESSION_KEY, JSON.stringify(sorted));
      } catch {
        // Ignore sessionStorage quota issues
      }

      setSelectedAlbumId((prev) => {
        if (prev === ALL_ALBUMS_ID) return ALL_ALBUMS_ID;
        const stillExists = sorted.some((a) => a.identifier === prev);
        return stillExists ? prev : ALL_ALBUMS_ID;
      });
    } catch (err) {
      console.error('Error loading local albums:', err);
      if (cached.length === 0) {
        setErrorMessage('Izin akses foto diperlukan untuk menampilkan folder galeri lokal.');
      }
    } finally {
      setIsLoadingAlbums(false);
    }
  }, []);

  const fetchMediasBatch = useCallback(async (albumId: string, offset: number) => {
    const options = {
      quantity: PAGE_SIZE,
      offset,
      thumbnailWidth: 250,
      thumbnailHeight: 250,
      thumbnailQuality: 60,
      types: 'photos' as const,
      ...(albumId !== ALL_ALBUMS_ID ? { albumIdentifier: albumId } : {}),
      sort: [{ key: 'creationDate' as const, ascending: false }],
    };

    const res = await Media.getMedias(
      options as Parameters<typeof Media.getMedias>[0]
    );
    return res.medias || [];
  }, []);

  const loadInitialMedias = useCallback(
    async (albumId: string) => {
      setIsLoadingPhotos(true);
      setErrorMessage(null);
      setPhotos([]);
      setHasMore(false);
      try {
        const accumulated: MediaAsset[] = [];
        const seenIds = new Set<string>();
        let offset = 0;
        let lastBatchLength = 0;
        let batchesFetched = 0;

        while (batchesFetched <= MAX_AUTO_SKIP_BATCHES) {
          const batch = await fetchMediasBatch(albumId, offset);
          lastBatchLength = batch.length;
          batchesFetched++;

          for (const item of batch) {
            if (item.identifier && !seenIds.has(item.identifier)) {
              seenIds.add(item.identifier);
              accumulated.push(item);
            }
          }

          if (batch.length < PAGE_SIZE) {
            break;
          }

          const usedSet = usedIdsRef.current;
          const unpickedCount = usedSet
            ? accumulated.filter((item) => !usedSet.has(item.identifier)).length
            : accumulated.length;

          if (unpickedCount >= 6) {
            break;
          }

          offset += batch.length;
        }

        setPhotos(accumulated);
        setHasMore(lastBatchLength >= PAGE_SIZE);
      } catch (err) {
        console.error('Error loading local medias:', err);
        setErrorMessage('Gagal memuat foto dari folder ini.');
        setPhotos([]);
      } finally {
        setIsLoadingPhotos(false);
      }
    },
    [fetchMediasBatch]
  );

  const handleLoadMore = async () => {
    if (isLoadingMore || !hasMore) return;
    setIsLoadingMore(true);
    try {
      const nextBatch = await fetchMediasBatch(selectedAlbumId, photos.length);
      setPhotos((prev) => {
        const seen = new Set(prev.map((p) => p.identifier));
        const appended = nextBatch.filter((item) => item.identifier && !seen.has(item.identifier));
        return [...prev, ...appended];
      });
      setHasMore(nextBatch.length >= PAGE_SIZE);
    } catch (err) {
      console.error('Error loading more medias:', err);
    } finally {
      setIsLoadingMore(false);
    }
  };

  useBackHandler(isOpen, onClose, 60);
  useBackHandler(isOpen && showVerticalFolders, () => setShowVerticalFolders(false), 65);
  useBackHandler(isOpen && Boolean(previewAsset), () => setPreviewAsset(null), 70);

  useEffect(() => {
    if (!isOpen) {
      setPreviewAsset(null);
      setShowVerticalFolders(false);
      setPhotos([]);
      setHasMore(false);
      return;
    }
    setPreviewAsset(null);
    setShowVerticalFolders(false);
    setShowAlreadyPicked(false);
    const savedAlbum = (() => {
      try {
        return localStorage.getItem(LAST_ALBUM_STORAGE_KEY) || ALL_ALBUMS_ID;
      } catch {
        return ALL_ALBUMS_ID;
      }
    })();
    setSelectedAlbumId(savedAlbum);
    void loadAlbums(false);
  }, [isOpen, loadAlbums]);

  useEffect(() => {
    if (!isOpen) return;
    void loadInitialMedias(selectedAlbumId);
  }, [isOpen, selectedAlbumId, loadInitialMedias]);

  const handleSelectAlbum = (albumId: string, fromVerticalList: boolean = false) => {
    setSelectedAlbumId(albumId);
    if (fromVerticalList) {
      setShowVerticalFolders(false);
      setTimeout(() => {
        tabRefs.current[albumId]?.scrollIntoView({
          inline: 'center',
          behavior: 'smooth',
          block: 'nearest',
        });
      }, 40);
    }
    try {
      localStorage.setItem(LAST_ALBUM_STORAGE_KEY, albumId);
    } catch {
      // Ignore storage errors
    }
  };

  const handleConfirmAsset = async (asset: MediaAsset) => {
    try {
      setIsSelectingPhoto(true);
      const compressed = await loadAndCompressMediaAsset(asset);
      onSelectPhoto(compressed, asset.identifier);
      setPreviewAsset(null);
      onClose();
    } catch (err) {
      console.error('Error selecting media asset:', err);
      setErrorMessage('Gagal memproses foto yang dipilih. Coba pilih foto lain.');
    } finally {
      setIsSelectingPhoto(false);
    }
  };

  if (!isOpen) return null;

  const activeAlbumName =
    selectedAlbumId === ALL_ALBUMS_ID
      ? 'Semua'
      : albums.find((a) => a.identifier === selectedAlbumId)?.name || 'Folder';

  const hiddenCount = usedMediaIdentifiers
    ? photos.filter((asset) => usedMediaIdentifiers.has(asset.identifier)).length
    : 0;

  const displayedPhotos =
    showAlreadyPicked || !usedMediaIdentifiers
      ? photos
      : photos.filter((asset) => !usedMediaIdentifiers.has(asset.identifier));

  return (
    <div
      className="fixed inset-0 z-50 bg-black/80 backdrop-blur-xs flex flex-col sm:items-center sm:justify-center sm:p-4"
      onClick={onClose}
    >
      <div
        className="w-full h-full sm:h-[85vh] sm:max-w-lg bg-white border-0 sm:border-2 sm:border-black flex flex-col overflow-hidden shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Modal Header */}
        <div className="bg-slate-900 text-white px-3 py-2.5 flex items-center justify-between border-b border-black shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            <FolderOpen className="w-4 h-4 text-amber-400 shrink-0" />
            <span className="font-bold text-sm truncate">Pilih Foto</span>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => {
                void loadAlbums(true);
                void loadInitialMedias(selectedAlbumId);
              }}
              className="p-1.5 bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700"
              title="Muat ulang daftar folder & foto"
            >
              <RefreshCw
                className={`w-3.5 h-3.5 ${
                  isLoadingAlbums || isLoadingPhotos ? 'animate-spin' : ''
                }`}
              />
            </button>
            <button
              type="button"
              onClick={onClose}
              className="px-2 py-1 bg-slate-800 hover:bg-slate-700 text-white border border-slate-700 text-xs font-bold flex items-center gap-1"
            >
              <X className="w-3.5 h-3.5" />
              <span>Tutup</span>
            </button>
          </div>
        </div>

        {/* Album Selector Bar: Horizontal Scrollable Tabs + Clickable Vertical Scroll Folder Button */}
        <div className="bg-slate-100 border-b border-slate-300 px-2 py-2 flex items-center gap-1.5 shrink-0">
          <div className="flex-1 min-w-0 overflow-x-auto">
            <div className="flex items-center gap-1.5 min-w-max">
              <button
                ref={(el) => {
                  tabRefs.current[ALL_ALBUMS_ID] = el;
                }}
                type="button"
                onClick={() => handleSelectAlbum(ALL_ALBUMS_ID)}
                className={`px-3 py-1.5 text-xs font-bold border transition whitespace-nowrap ${
                  selectedAlbumId === ALL_ALBUMS_ID
                    ? 'bg-slate-900 text-amber-300 border-black'
                    : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-200'
                }`}
              >
                Semua
              </button>

              {albums.map((album) => {
                const isSelected = selectedAlbumId === album.identifier;
                return (
                  <button
                    key={album.identifier}
                    ref={(el) => {
                      tabRefs.current[album.identifier] = el;
                    }}
                    type="button"
                    onClick={() => handleSelectAlbum(album.identifier)}
                    className={`px-3 py-1.5 text-xs font-bold border transition whitespace-nowrap ${
                      isSelected
                        ? 'bg-slate-900 text-amber-300 border-black'
                        : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-200'
                    }`}
                  >
                    {album.name || 'Folder'}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Tombol Klik untuk Buka Daftar Folder Scroll Vertikal */}
          <button
            type="button"
            onClick={() => setShowVerticalFolders((prev) => !prev)}
            title="Pilih folder lewat daftar scroll vertikal"
            className={`shrink-0 px-2.5 py-1.5 text-xs font-bold border flex items-center gap-1 transition active:scale-95 ${
              showVerticalFolders
                ? 'bg-slate-900 text-amber-300 border-black'
                : 'bg-white hover:bg-slate-200 text-slate-900 border-slate-400'
            }`}
          >
            <List className="w-3.5 h-3.5 shrink-0" />
            <span>Folder</span>
            {showVerticalFolders ? (
              <ChevronUp className="w-3 h-3 shrink-0" />
            ) : (
              <ChevronDown className="w-3 h-3 shrink-0" />
            )}
          </button>
        </div>

        {/* Body Container (holds Photo Grid + optional Vertical Scroll Folder Overlay) */}
        <div className="flex-1 relative overflow-hidden flex flex-col">
          {/* Vertical Scrollable Folder List Drawer/Overlay */}
          {showVerticalFolders && (
            <div className="absolute inset-0 z-30 bg-white flex flex-col animate-in fade-in duration-100">
              <div className="px-3 py-2 bg-slate-800 text-white border-b border-black flex items-center justify-between gap-2 shrink-0">
                <div className="flex items-center gap-1.5 min-w-0">
                  <FolderOpen className="w-4 h-4 text-amber-300 shrink-0" />
                  <span className="text-xs font-bold truncate">
                    Pilih Folder ({albums.length + 1})
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => setShowVerticalFolders(false)}
                  className="px-2 py-1 bg-slate-700 hover:bg-slate-600 text-white text-[11px] font-bold border border-slate-600 flex items-center gap-1 shrink-0"
                >
                  <X className="w-3 h-3" />
                  <span>Tutup</span>
                </button>
              </div>

              <div className="flex-1 overflow-y-auto divide-y divide-slate-200 bg-slate-50">
                <button
                  type="button"
                  onClick={() => handleSelectAlbum(ALL_ALBUMS_ID, true)}
                  className={`w-full px-3.5 py-3 flex items-center justify-between gap-2 text-left transition ${
                    selectedAlbumId === ALL_ALBUMS_ID
                      ? 'bg-slate-900 text-amber-300 font-bold'
                      : 'bg-white hover:bg-slate-100 text-slate-800 font-semibold'
                  }`}
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <ImageIcon
                      className={`w-4 h-4 shrink-0 ${
                        selectedAlbumId === ALL_ALBUMS_ID ? 'text-amber-300' : 'text-slate-500'
                      }`}
                    />
                    <span className="text-xs sm:text-sm truncate">Semua Foto</span>
                  </div>
                  {selectedAlbumId === ALL_ALBUMS_ID && (
                    <Check className="w-4 h-4 text-amber-300 shrink-0" />
                  )}
                </button>

                {albums.map((album) => {
                  const isSelected = selectedAlbumId === album.identifier;
                  return (
                    <button
                      key={album.identifier}
                      type="button"
                      onClick={() => handleSelectAlbum(album.identifier, true)}
                      className={`w-full px-3.5 py-3 flex items-center justify-between gap-2 text-left transition ${
                        isSelected
                          ? 'bg-slate-900 text-amber-300 font-bold'
                          : 'bg-white hover:bg-slate-100 text-slate-800 font-semibold'
                      }`}
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        <FolderOpen
                          className={`w-4 h-4 shrink-0 ${
                            isSelected ? 'text-amber-300' : 'text-slate-500'
                          }`}
                        />
                        <span className="text-xs sm:text-sm truncate">
                          {album.name || 'Folder'}
                        </span>
                      </div>
                      {isSelected && <Check className="w-4 h-4 text-amber-300 shrink-0" />}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* Body: 3-Column Photo Grid */}
          <div className="flex-1 overflow-y-auto p-2 bg-slate-50 relative">
            {isSelectingPhoto && (
              <div className="absolute inset-0 z-20 bg-white/80 flex flex-col items-center justify-center gap-2">
                <div className="w-6 h-6 border-2 border-slate-900 border-t-transparent rounded-full animate-spin" />
                <span className="text-xs font-bold text-slate-800">
                  Memasukkan foto ke kotak...
                </span>
              </div>
            )}

            {/* Info bar for already-inputted photos temporarily hidden */}
            {hiddenCount > 0 && !errorMessage && (
              <div className="mb-2 px-2.5 py-1.5 bg-slate-200/80 border border-slate-300 flex items-center justify-between gap-2 text-[11px] text-slate-700">
                <span className="truncate font-medium">
                  {showAlreadyPicked
                    ? `Menampilkan ${hiddenCount} foto yang sudah diinput`
                    : `${hiddenCount} foto sudah diinput disembunyikan sementara`}
                </span>
                <button
                  type="button"
                  onClick={() => setShowAlreadyPicked((prev) => !prev)}
                  className="shrink-0 font-bold text-slate-900 hover:text-black flex items-center gap-1 underline"
                >
                  {showAlreadyPicked ? (
                    <>
                      <EyeOff className="w-3 h-3" />
                      <span>Sembunyikan</span>
                    </>
                  ) : (
                    <>
                      <Eye className="w-3 h-3" />
                      <span>Tampilkan</span>
                    </>
                  )}
                </button>
              </div>
            )}

            {errorMessage ? (
              <div className="h-full flex flex-col items-center justify-center text-center p-4 space-y-3">
                <ImageIcon className="w-10 h-10 text-slate-400" />
                <p className="text-xs text-slate-700 font-medium max-w-xs">{errorMessage}</p>
                <div className="flex flex-wrap items-center justify-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      void loadAlbums(true);
                      void loadInitialMedias(selectedAlbumId);
                    }}
                    className="px-3 py-1.5 bg-slate-900 text-white text-xs font-bold border border-black"
                  >
                    Coba Lagi
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      onClose();
                      onFallbackFilePicker();
                    }}
                    className="px-3 py-1.5 bg-white text-slate-800 text-xs font-semibold border border-slate-400"
                  >
                    Buka Pemilih File HP
                  </button>
                </div>
              </div>
            ) : isLoadingPhotos && photos.length === 0 ? (
              <div className="h-full flex flex-col items-center justify-center gap-2 py-12">
                <div className="w-6 h-6 border-2 border-slate-900 border-t-transparent rounded-full animate-spin" />
                <span className="text-xs text-slate-600 font-medium">
                  Memuat foto di {activeAlbumName}...
                </span>
              </div>
            ) : displayedPhotos.length === 0 ? (
              <div className="h-full flex flex-col items-center justify-center text-center p-6 space-y-2.5">
                <ImageIcon className="w-9 h-9 text-slate-400" />
                <p className="text-xs text-slate-600 font-medium max-w-xs">
                  {photos.length > 0 && hiddenCount > 0
                    ? `Semua ${hiddenCount} foto yang dimuat di "${activeAlbumName}" sudah diinput ke laporan.`
                    : 'Belum ada foto di folder ini.'}
                </p>
                <div className="flex flex-wrap items-center justify-center gap-2">
                  {photos.length > 0 && hiddenCount > 0 && (
                    <button
                      type="button"
                      onClick={() => setShowAlreadyPicked(true)}
                      className="px-3 py-1.5 bg-white text-slate-900 text-xs font-bold border border-slate-400"
                    >
                      Tampilkan Foto Terinput
                    </button>
                  )}
                  {hasMore && (
                    <button
                      type="button"
                      disabled={isLoadingMore}
                      onClick={() => void handleLoadMore()}
                      className="px-3 py-1.5 bg-slate-900 text-white text-xs font-bold border border-black"
                    >
                      {isLoadingMore ? 'Memuat...' : 'Muat Lebih Banyak'}
                    </button>
                  )}
                  {photos.length === 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        onClose();
                        onFallbackFilePicker();
                      }}
                      className="px-3 py-1.5 bg-slate-800 text-white text-xs font-semibold border border-black"
                    >
                      Cari Lewat File Manager
                    </button>
                  )}
                </div>
              </div>
            ) : (
              <div className="space-y-2.5">
                <div className="grid grid-cols-3 gap-1.5 sm:gap-2">
                  {displayedPhotos.map((asset) => {
                    const thumbSrc = getThumbnailSrc(asset);
                    const isAlreadyUsed = Boolean(usedMediaIdentifiers?.has(asset.identifier));
                    return (
                      <div
                        key={asset.identifier}
                        onClick={() => void handleConfirmAsset(asset)}
                        className={`relative aspect-square bg-slate-200 border overflow-hidden cursor-pointer group active:scale-98 transition ${
                          isAlreadyUsed ? 'border-amber-500 opacity-75' : 'border-slate-300'
                        }`}
                      >
                        {thumbSrc ? (
                          <img
                            src={thumbSrc}
                            alt="Foto lokal"
                            className="w-full h-full object-cover"
                            loading="lazy"
                          />
                        ) : (
                          <div className="w-full h-full flex items-center justify-center text-slate-400">
                            <ImageIcon className="w-5 h-5" />
                          </div>
                        )}

                        {isAlreadyUsed && (
                          <span className="absolute bottom-1 left-1 px-1 py-0.5 bg-amber-400 text-slate-950 text-[9px] font-black leading-none border border-black">
                            Terinput
                          </span>
                        )}

                        {/* Tombol Preview / Perbesar kecil di pojok kanan atas */}
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setPreviewAsset(asset);
                          }}
                          title="Perbesar / Preview foto"
                          className="absolute top-1 right-1 w-6 h-6 bg-black/75 hover:bg-black text-white flex items-center justify-center border border-white/40 shadow-sm"
                        >
                          <ZoomIn className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    );
                  })}
                </div>

                {hasMore && (
                  <button
                    type="button"
                    disabled={isLoadingMore}
                    onClick={() => void handleLoadMore()}
                    className="w-full py-2 bg-white hover:bg-slate-100 disabled:opacity-50 text-slate-900 font-bold text-xs border border-slate-400 flex items-center justify-center gap-1.5"
                  >
                    {isLoadingMore ? (
                      <>
                        <div className="w-3.5 h-3.5 border-2 border-slate-900 border-t-transparent rounded-full animate-spin" />
                        <span>Memuat foto lainnya...</span>
                      </>
                    ) : (
                      <span>Muat Lebih Banyak</span>
                    )}
                  </button>
                )}
              </div>
            )}
          </div>
        </div>

        {/* Footer Info & Alternative File Picker */}
        <div className="bg-white border-t border-slate-300 px-3 py-2 flex items-center justify-between gap-2 text-[11px] text-slate-600 shrink-0">
          <span className="truncate">
            Folder: <strong className="text-slate-900">{activeAlbumName}</strong> &bull; Ketuk foto
            untuk memilih
          </span>
          <button
            type="button"
            onClick={() => {
              onClose();
              onFallbackFilePicker();
            }}
            className="shrink-0 font-bold text-slate-800 hover:text-black underline"
          >
            File Lain
          </button>
        </div>
      </div>

      {/* Fullscreen Preview Overlay Before Picking */}
      {previewAsset && (
        <div
          className="fixed inset-0 z-[60] bg-black flex flex-col justify-between p-3"
          onClick={(e) => {
            e.stopPropagation();
            setPreviewAsset(null);
          }}
        >
          <div className="flex items-center justify-between text-white pb-2 border-b border-slate-800">
            <span className="font-bold text-xs">Pratinjau Foto Penuh</span>
            <button
              type="button"
              onClick={() => setPreviewAsset(null)}
              className="bg-slate-800 px-3 py-1 text-xs font-bold border border-slate-700"
            >
              Kembali
            </button>
          </div>

          <div
            className="flex-1 flex items-center justify-center overflow-hidden py-2"
            onClick={(e) => e.stopPropagation()}
          >
            <img
              src={
                previewAsset.identifier
                  ? getThumbnailSrc({ ...previewAsset, data: '' }) || getThumbnailSrc(previewAsset)
                  : getThumbnailSrc(previewAsset)
              }
              onError={(e) => {
                const fallback = getThumbnailSrc(previewAsset);
                if (fallback && e.currentTarget.src !== fallback) {
                  e.currentTarget.src = fallback;
                }
              }}
              alt="Preview penuh"
              className="max-h-full max-w-full object-contain"
            />
          </div>

          <div
            className="grid grid-cols-2 gap-2 pt-2 border-t border-slate-800"
            onClick={(e) => e.stopPropagation()}
          >
            <button
              type="button"
              onClick={() => setPreviewAsset(null)}
              className="py-2.5 bg-slate-800 hover:bg-slate-700 text-white text-xs font-bold border border-slate-600"
            >
              Batal
            </button>
            <button
              type="button"
              disabled={isSelectingPhoto}
              onClick={() => void handleConfirmAsset(previewAsset)}
              className="py-2.5 bg-amber-400 hover:bg-amber-300 text-slate-950 text-xs font-black border border-amber-200 flex items-center justify-center gap-1.5"
            >
              <Check className="w-4 h-4 stroke-[2.5]" />
              <span>Gunakan Foto Ini</span>
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
