import { Injectable, inject } from '@angular/core';
import { Api } from '../api/api';
import { ResourcePayload, ResourceResponse, ResourceUse } from '../api/models';
import { resource } from './resource';

/** The business's resources (V140). Twin of `resources_providers.dart`. */
@Injectable({ providedIn: 'root' })
export class ResourcesStore {
  private readonly api = inject(Api);
  private static readonly path = '/businesses/me/resources';

  readonly list = resource<ResourceResponse[]>(() => this.api.get<ResourceResponse[]>(ResourcesStore.path), []);
  readonly all = this.list.value;

  load(): Promise<void> {
    return this.list.load();
  }

  byId(id: number): ResourceResponse | undefined {
    return this.all().find((r) => r.id === id);
  }

  /** What a service uses today, as the resources say. */
  usesOf(serviceId: number): ResourceUse[] {
    return this.all().flatMap((r) => {
      const use = r.services.find((s) => s.serviceId === serviceId);
      return use
        ? [{ resourceId: r.id, application: use.application, processing: use.processing, finish: use.finish }]
        : [];
    });
  }

  /** Creates or saves one. Comes back with the warning, if any. */
  async save(id: number | null, payload: ResourcePayload): Promise<ResourceResponse> {
    const saved =
      id == null
        ? await this.api.post<ResourceResponse>(ResourcesStore.path, payload)
        : await this.api.put<ResourceResponse>(`${ResourcesStore.path}/${id}`, payload);
    await this.list.reload();
    return saved;
  }

  async remove(id: number): Promise<void> {
    await this.api.delete(`${ResourcesStore.path}/${id}`);
    await this.list.reload();
  }

  /** Replaces what a service uses. Returns every resource, with the warning on those touched. */
  async setForService(serviceId: number, uses: ResourceUse[]): Promise<ResourceResponse[]> {
    const all = await this.api.put<ResourceResponse[]>(`${ResourcesStore.path}/service/${serviceId}`, uses);
    await this.list.reload();
    return all;
  }
}

/** «Hay 2 momentos con más citas usando «Plancha» de las que caben; el primero, …». */
export function overbookedText(r: ResourceResponse, when: (iso: string) => string): string | null {
  const moments = r.overbookedMoments ?? 0;
  if (moments <= 0) return null;
  const count = moments === 1 ? 'Hay un momento' : `Hay ${moments} momentos`;
  const first = r.firstOverbookedAt ? `; el primero, ${when(r.firstOverbookedAt)}` : '';
  return `${count} con más citas usando «${r.name}» de las que caben${first}. Esas citas se mantienen y las nuevas ya respetan el límite.`;
}
