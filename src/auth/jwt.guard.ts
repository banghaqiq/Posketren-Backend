import {
  CanActivate,
  ExecutionContext,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { PrismaService } from '../prisma/prisma.service';

interface CachedSession {
  sessionId: string;
  expiresAt: number;
  cachedAt: number;
  user: {
    id: string;
    username: string;
    name: string;
    role: string;
    wilayah: string | null;
    photo: string | null;
  };
}

// Short-lived in-memory session cache (30s TTL) to eliminate redundant remote DB roundtrips per request
// Explicitly invalidated on login, logout, password/profile update, lock, and unlock.
const SESSION_CACHE_TTL_MS = 30 * 1000;
const sessionCache = new Map<string, CachedSession>();

export function invalidateSessionCache(userId?: string) {
  if (userId) {
    sessionCache.delete(userId);
  } else {
    sessionCache.clear();
  }
}

export async function verifyTokenAndSession(
  token: string,
  jwtService: JwtService,
  prisma: PrismaService,
) {
  const payload = await jwtService.verifyAsync(token);
  const userId = payload.id || payload.sub;
  const sessionId = payload.sessionId;

  if (!userId || !sessionId) {
    throw new UnauthorizedException('Identitas sesi tidak valid');
  }

  const nowMs = Date.now();
  const cached = sessionCache.get(userId);
  if (
    cached &&
    cached.sessionId === sessionId &&
    cached.expiresAt > nowMs &&
    nowMs - cached.cachedAt < SESSION_CACHE_TTL_MS
  ) {
    return cached.user;
  }

  const operator = await prisma.operator.findUnique({
    where: { id: userId },
    select: {
      id: true,
      username: true,
      name: true,
      role: true,
      wilayah: true,
      photo: true,
      locked_until: true,
      active_session_id: true,
      session_expires_at: true,
    },
  });

  if (!operator) {
    sessionCache.delete(userId);
    throw new UnauthorizedException(
      'Akun pengguna tidak ditemukan atau telah dinonaktifkan',
    );
  }

  // Pastikan token berasal dari sesi perangkat yang masih aktif.
  if (
    operator.active_session_id !== sessionId ||
    !operator.session_expires_at ||
    operator.session_expires_at.getTime() <= nowMs
  ) {
    sessionCache.delete(userId);
    throw new UnauthorizedException(
      'Sesi ini sudah berakhir atau telah digantikan. Silakan login kembali.',
    );
  }

  if (operator.locked_until && operator.locked_until.getTime() > nowMs) {
    sessionCache.delete(userId);
    throw new UnauthorizedException(
      'Akun sedang terkunci karena keamanan',
    );
  }

  const userProfile = {
    id: operator.id,
    username: operator.username,
    name: operator.name,
    role: operator.role,
    wilayah: operator.wilayah,
    photo: operator.photo,
  };

  if (sessionCache.size > 2000) {
    sessionCache.clear();
  }

  sessionCache.set(userId, {
    sessionId,
    expiresAt: operator.session_expires_at.getTime(),
    cachedAt: nowMs,
    user: userProfile,
  });

  return userProfile;
}

@Injectable()
export class JwtAuthGuard implements CanActivate {
  constructor(
    private jwtService: JwtService,
    private prisma: PrismaService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest();

    const token =
      request.cookies?.['access_token'] ||
      this.extractTokenFromHeader(request);

    if (!token) {
      throw new UnauthorizedException('Sesi tidak ditemukan atau kedaluwarsa');
    }

    try {
      request['user'] = await verifyTokenAndSession(
        token,
        this.jwtService,
        this.prisma,
      );

      return true;
    } catch (err: any) {
      if (err instanceof UnauthorizedException) throw err;

      throw new UnauthorizedException('Token tidak valid atau kedaluwarsa');
    }
  }

  private extractTokenFromHeader(request: any): string | undefined {
    const [type, token] =
      request.headers.authorization?.split(' ') ?? [];

    return type === 'Bearer' ? token : undefined;
  }
}
